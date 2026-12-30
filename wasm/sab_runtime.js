// Worker-side runtime for SharedArrayBuffer ARPANET links + console I/O.
import {
  MAX_CHANNELS, CHAN_BASE_I32, CHAN_STRIDE_I32, RING_OFFSET, RING_SIZE, RING_MASK,
  NOTIFY_BASE_I32, SLEEP_DUMMY_I32,
  CH_SRC_PORT, CH_DST_PORT, CH_HEAD, CH_TAIL, CH_DST_NODE, CH_TX_PACKETS, CH_TX_WORDS,
  CH_LAST_TX_MS, CH_SRC_NODE, CH_LAST_FLAGS,
  CON_RING_OFFSET, CON_RING_SIZE, CON_RING_MASK,
} from "./sab_layout.js";

export function createArpaNet(netSAB, nodeId, onStatus = null) {
  const i32 = new Int32Array(netSAB);
  const u8 = new Uint8Array(netSAB);
  const startMs = performance.now();

  function lock() {
    while (Atomics.compareExchange(i32, 2, 0, 1) !== 0) {
      // tiny spin; only used during startup link registration
    }
  }
  function unlock() {
    Atomics.store(i32, 2, 0);
  }

  function findOrCreateChannel(srcPort, dstPort) {
    let n = Atomics.load(i32, 1);
    for (let i = 0; i < n; i++) {
      const b = CHAN_BASE_I32 + i * CHAN_STRIDE_I32;
      if (i32[b + CH_SRC_PORT] === srcPort && i32[b + CH_DST_PORT] === dstPort) {
        return i;
      }
    }
    if (n >= MAX_CHANNELS) return -1;
    const b = CHAN_BASE_I32 + n * CHAN_STRIDE_I32;
    i32[b + CH_SRC_PORT] = srcPort;
    i32[b + CH_DST_PORT] = dstPort;
    i32[b + CH_HEAD] = 0;
    i32[b + CH_TAIL] = 0;
    i32[b + CH_DST_NODE] = -1;
    i32[b + CH_SRC_NODE] = -1;
    i32[b + CH_TX_PACKETS] = 0;
    i32[b + CH_TX_WORDS] = 0;
    i32[b + CH_LAST_TX_MS] = 0;
    i32[b + CH_LAST_FLAGS] = 0;
    Atomics.store(i32, 1, n + 1);
    return n;
  }

  return {
    registerLink(lport, rport) {
      lock();
      try {
        const tx = findOrCreateChannel(lport, rport);
        const rx = findOrCreateChannel(rport, lport);
        if (tx < 0 || rx < 0) return -1;
        const txb = CHAN_BASE_I32 + tx * CHAN_STRIDE_I32;
        const rxb = CHAN_BASE_I32 + rx * CHAN_STRIDE_I32;
        Atomics.store(i32, txb + CH_SRC_NODE, nodeId);
        Atomics.store(i32, rxb + CH_DST_NODE, nodeId);
        return (tx << 16) | rx;
      } finally {
        unlock();
      }
    },

    send(txChan, heapU16, wordIdx, count) {
      const b = CHAN_BASE_I32 + txChan * CHAN_STRIDE_I32;
      const ringBase = RING_OFFSET + txChan * RING_SIZE;
      const need = (1 + count) * 2;
      const head = Atomics.load(i32, b + CH_HEAD);
      let tail = Atomics.load(i32, b + CH_TAIL);
      const used = (tail - head) & RING_MASK;
      const free = RING_SIZE - 2 - used;
      if (need > free) {
        // Drop packet if receiver is dead/not running (matches UDP semantics)
        return 0;
      }
      // Write count (little-endian uint16)
      u8[ringBase + tail] = count & 0xff;
      u8[ringBase + ((tail + 1) & RING_MASK)] = (count >> 8) & 0xff;
      tail = (tail + 2) & RING_MASK;
      // Write words
      let w0 = 0;
      for (let i = 0; i < count; i++) {
        const w = heapU16[wordIdx + i];
        if (i === 0) w0 = w;
        u8[ringBase + tail] = w & 0xff;
        u8[ringBase + ((tail + 1) & RING_MASK)] = (w >> 8) & 0xff;
        tail = (tail + 2) & RING_MASK;
      }
      Atomics.store(i32, b + CH_TAIL, tail);
      Atomics.add(i32, b + CH_TX_PACKETS, 1);
      Atomics.add(i32, b + CH_TX_WORDS, count);
      Atomics.store(i32, b + CH_LAST_TX_MS, (performance.now() - startMs) | 0);
      Atomics.store(i32, b + CH_LAST_FLAGS, w0);

      const dstNode = Atomics.load(i32, b + CH_DST_NODE);
      if (dstNode >= 0) {
        Atomics.add(i32, NOTIFY_BASE_I32 + dstNode, 1);
        Atomics.notify(i32, NOTIFY_BASE_I32 + dstNode, 1);
      }
      return count;
    },

    recv(rxChan, heapU16, wordIdx, maxbuf) {
      const b = CHAN_BASE_I32 + rxChan * CHAN_STRIDE_I32;
      const ringBase = RING_OFFSET + rxChan * RING_SIZE;
      let head = Atomics.load(i32, b + CH_HEAD);
      const tail = Atomics.load(i32, b + CH_TAIL);
      if (head === tail) return 0;
      const count = u8[ringBase + head] | (u8[ringBase + ((head + 1) & RING_MASK)] << 8);
      head = (head + 2) & RING_MASK;
      const copyN = (wordIdx !== 0 && maxbuf > 0) ? Math.min(count, maxbuf) : 0;
      for (let i = 0; i < count; i++) {
        const w = u8[ringBase + head] | (u8[ringBase + ((head + 1) & RING_MASK)] << 8);
        head = (head + 2) & RING_MASK;
        if (i < copyN) heapU16[wordIdx + i] = w;
      }
      Atomics.store(i32, b + CH_HEAD, head);
      return count;
    },

    wait(heap32, idx, nlinks, usec) {
      // Fast check if any RX channel already has data
      for (let i = 0; i < nlinks; i++) {
        const ch = heap32[idx + i];
        const b = CHAN_BASE_I32 + ch * CHAN_STRIDE_I32;
        if (Atomics.load(i32, b + CH_HEAD) !== Atomics.load(i32, b + CH_TAIL)) {
          return 1;
        }
      }
      if (usec <= 0) return 0;
      const myIdx = NOTIFY_BASE_I32 + nodeId;
      const cur = Atomics.load(i32, myIdx);
      // Re-check after reading notify counter to avoid lost wakeup
      for (let i = 0; i < nlinks; i++) {
        const ch = heap32[idx + i];
        const b = CHAN_BASE_I32 + ch * CHAN_STRIDE_I32;
        if (Atomics.load(i32, b + CH_HEAD) !== Atomics.load(i32, b + CH_TAIL)) {
          return 1;
        }
      }
      Atomics.wait(i32, myIdx, cur, usec / 1000.0);
      for (let i = 0; i < nlinks; i++) {
        const ch = heap32[idx + i];
        const b = CHAN_BASE_I32 + ch * CHAN_STRIDE_I32;
        if (Atomics.load(i32, b + CH_HEAD) !== Atomics.load(i32, b + CH_TAIL)) {
          return 1;
        }
      }
      return 0;
    },

    sleepMs(ms) {
      if (ms <= 0) return;
      Atomics.wait(i32, SLEEP_DUMMY_I32, 0, ms);
    },

    onStatus,
  };
}

export function createArpaConsole(conSAB, onOutput) {
  const i32 = new Int32Array(conSAB);
  const u8 = new Uint8Array(conSAB, CON_RING_OFFSET, CON_RING_SIZE);
  let outBuf = [];
  let lastFlush = performance.now();

  function flush() {
    if (outBuf.length === 0) return;
    const chunk = new Uint8Array(outBuf);
    outBuf = [];
    lastFlush = performance.now();
    if (onOutput) onOutput(chunk);
  }

  return {
    poll() {
      // Also opportunistically flush console output so single prompts appear immediately
      if (outBuf.length > 0 && performance.now() - lastFlush >= 8) {
        flush();
      }
      const head = Atomics.load(i32, 0);
      const tail = Atomics.load(i32, 1);
      if (head === tail) return -1;
      const ch = u8[head];
      Atomics.store(i32, 0, (head + 1) & CON_RING_MASK);
      return ch;
    },
    wait(ms) {
      flush();
      const head = Atomics.load(i32, 0);
      const tail = Atomics.load(i32, 1);
      if (head !== tail) return 1;
      const cur = Atomics.load(i32, 2);
      if (Atomics.load(i32, 0) !== Atomics.load(i32, 1)) return 1;
      Atomics.wait(i32, 2, cur, ms);
      return Atomics.load(i32, 0) !== Atomics.load(i32, 1) ? 1 : 0;
    },
    putchar(c) {
      outBuf.push(c & 0xff);
      if (c === 10 || c === 13 || outBuf.length >= 64 || performance.now() - lastFlush >= 12) {
        flush();
      }
    },
    flush,
  };
}
