// SharedArrayBuffer layout for in-page ARPANET packet transport.
// Used by main thread (for 60fps packet animation + topology setup) and all simulator Web Workers.
//
// Layout:
//   [0 .. 4095]                 Header:
//     Int32[0] = magic (0x41525041 "ARPA")
//     Int32[1] = numChannels (allocated directed channels)
//     Int32[2] = lock (spinlock for channel registration)
//     Int32[3] = epochMs0 (start time reference)
//     Int32[16 .. 79] = nodeNotify[64]  (futex word per nodeId; Atomics.wait / Atomics.notify)
//     Int32[80 .. 80] = sleepDummy      (always 0; for pure Atomics.wait(arr, idx, 0, ms) sleeps)
//   [4096 .. 4096 + 128*64]     Channel descriptors (128 channels x 64 bytes = 8192 bytes):
//     Each channel i (Int32 offset = 1024 + i*16):
//       +0: srcPort     (uint32, e.g. 11006)
//       +1: dstPort     (uint32, e.g. 11012)
//       +2: head        (uint32, byte offset in ring [0..RING_SIZE-1], consumer)
//       +3: tail        (uint32, byte offset in ring [0..RING_SIZE-1], producer)
//       +4: dstNodeId   (int32,  -1 if receiver not yet attached)
//       +5: txPackets   (uint32, monotonic count of packets sent — read by UI for map animation!)
//       +6: txWords     (uint32, monotonic count of 16-bit words sent)
//       +7: lastTxMs    (uint32, ms since page start)
//       +8: srcNodeId   (int32,  -1 if sender not yet attached)
//       +9: lastFlags   (uint32, last word0 flags for host ready-line inspection)
//   [12288 .. ]                 Ring buffers: 128 x 65536 bytes (8 MB)
//     Packet encoding inside ring (always 2-byte aligned, wraps cleanly):
//       uint16 count (1..1024), followed by uint16 data[count].

export const SAB_MAGIC = 0x41525041;
export const MAX_NODES = 64;
export const MAX_CHANNELS = 128;
export const HEADER_BYTES = 4096;
export const CHAN_DESC_BYTES = 64; // 16 Int32s
export const CHAN_DESC_OFFSET = HEADER_BYTES;
export const RING_OFFSET = CHAN_DESC_OFFSET + MAX_CHANNELS * CHAN_DESC_BYTES; // 12288
export const RING_SIZE = 65536; // power of 2
export const RING_MASK = RING_SIZE - 1;
export const TOTAL_SAB_BYTES = RING_OFFSET + MAX_CHANNELS * RING_SIZE; // ~8.4 MB

export const NOTIFY_BASE_I32 = 16;
export const SLEEP_DUMMY_I32 = 80;
export const CHAN_BASE_I32 = CHAN_DESC_OFFSET >> 2;
export const CHAN_STRIDE_I32 = CHAN_DESC_BYTES >> 2;

export const CH_SRC_PORT = 0;
export const CH_DST_PORT = 1;
export const CH_HEAD = 2;
export const CH_TAIL = 3;
export const CH_DST_NODE = 4;
export const CH_TX_PACKETS = 5;
export const CH_TX_WORDS = 6;
export const CH_LAST_TX_MS = 7;
export const CH_SRC_NODE = 8;
export const CH_LAST_FLAGS = 9;

// Console keyboard SharedArrayBuffer (per host worker): 16 KB
//   Int32[0] = head, Int32[1] = tail, Int32[2] = notify
//   Bytes [64 .. 64 + 8192) = keyboard ring buffer
export const CON_RING_OFFSET = 64;
export const CON_RING_SIZE = 8192;
export const CON_RING_MASK = CON_RING_SIZE - 1;
export const CON_SAB_BYTES = CON_RING_OFFSET + CON_RING_SIZE;

export function createNetSAB() {
  const sab = new SharedArrayBuffer(TOTAL_SAB_BYTES);
  const i32 = new Int32Array(sab);
  Atomics.store(i32, 0, SAB_MAGIC);
  Atomics.store(i32, 1, 0);
  Atomics.store(i32, 2, 0);
  for (let i = 0; i < MAX_CHANNELS; i++) {
    const base = CHAN_BASE_I32 + i * CHAN_STRIDE_I32;
    i32[base + CH_DST_NODE] = -1;
    i32[base + CH_SRC_NODE] = -1;
  }
  return sab;
}

export function createConsoleSAB() {
  return new SharedArrayBuffer(CON_SAB_BYTES);
}

export function pushConsoleInput(conSAB, strOrBytes) {
  const i32 = new Int32Array(conSAB);
  const u8 = new Uint8Array(conSAB, CON_RING_OFFSET, CON_RING_SIZE);
  const bytes = typeof strOrBytes === "string"
    ? new TextEncoder().encode(strOrBytes)
    : strOrBytes;
  let tail = Atomics.load(i32, 1);
  const head = Atomics.load(i32, 0);
  for (let i = 0; i < bytes.length; i++) {
    const next = (tail + 1) & CON_RING_MASK;
    if (next === head) break; // full
    u8[tail] = bytes[i];
    tail = next;
  }
  Atomics.store(i32, 1, tail);
  Atomics.add(i32, 2, 1);
  Atomics.notify(i32, 2, 1);
}
