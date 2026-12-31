// Worker-side sparse / OPFS disk backend for SIMH /sdsk/<name> files.
// Uses OPFS FileSystemSyncAccessHandle when available (zero-copy, ~0 MB JS RAM, cached across visits),
// and falls back to an in-memory sparse chunk store (for Node tests or restricted browser contexts).

const CHUNK_SIZE = 65536;
const ZERO_CHUNK = new Uint8Array(CHUNK_SIZE);
const ITS_FILLER = new Uint8Array(CHUNK_SIZE);
{
  const pat = [0xdc, 0xca, 0xdc, 0xca, 0x0c, 0x00, 0x00, 0x00];
  for (let i = 0; i < CHUNK_SIZE; i++) ITS_FILLER[i] = pat[i & 7];
}

async function gunzipToReader(response) {
  const ds = new DecompressionStream("gzip");
  return response.body.pipeThrough(ds).getReader();
}

async function readExact(reader, state, n) {
  const out = new Uint8Array(n);
  let filled = 0;
  while (filled < n) {
    if (state.buf && state.pos < state.buf.length) {
      const take = Math.min(n - filled, state.buf.length - state.pos);
      out.set(state.buf.subarray(state.pos, state.pos + take), filled);
      state.pos += take;
      filled += take;
    } else {
      const { value, done } = await reader.read();
      if (done) throw new Error("Unexpected EOF in .sdsk stream (needed " + n + ", got " + filled + ")");
      state.buf = value;
      state.pos = 0;
    }
  }
  return out;
}

class OpfsDisk {
  constructor(handle, size) {
    this.handle = handle;
    this.size = size;
    this.pos = 0;
  }
  read(dst, offset, len) {
    if (offset >= this.size) return 0;
    const avail = Math.min(len, this.size - offset);
    const n = this.handle.read(dst.subarray(0, avail), { at: offset });
    this.pos = offset + n;
    return n;
  }
  write(src, offset, len) {
    const n = this.handle.write(src.subarray(0, len), { at: offset });
    this.pos = offset + n;
    if (this.pos > this.size) this.size = this.pos;
    return n;
  }
}

class SparseMemDisk {
  constructor(size, chunkSize, tags, chunks) {
    this.size = size;
    this.chunkSize = chunkSize;
    this.tags = tags;     // Uint8Array: 0=zero, 1=its-filler, 2=data
    this.chunks = chunks; // Array<Uint8Array|null>
    this.pos = 0;
  }
  read(dst, offset, len) {
    if (offset >= this.size) return 0;
    const avail = Math.min(len, this.size - offset);
    let done = 0;
    while (done < avail) {
      const cur = offset + done;
      const ci = Math.floor(cur / this.chunkSize);
      const co = cur - ci * this.chunkSize;
      const take = Math.min(avail - done, this.chunkSize - co);
      const tag = ci < this.tags.length ? this.tags[ci] : 0;
      if (tag === 0) {
        dst.fill(0, done, done + take);
      } else if (tag === 1) {
        dst.set(ITS_FILLER.subarray(co, co + take), done);
      } else {
        const ch = this.chunks[ci];
        if (ch) dst.set(ch.subarray(co, co + take), done);
        else dst.fill(0, done, done + take);
      }
      done += take;
    }
    this.pos = offset + done;
    return done;
  }
  write(src, offset, len) {
    let done = 0;
    while (done < len) {
      const cur = offset + done;
      const ci = Math.floor(cur / this.chunkSize);
      const co = cur - ci * this.chunkSize;
      const take = Math.min(len - done, this.chunkSize - co);
      if (ci >= this.tags.length) {
        const newTags = new Uint8Array(ci + 64);
        newTags.set(this.tags);
        this.tags = newTags;
      }
      let ch = this.chunks[ci];
      if (!ch) {
        ch = new Uint8Array(this.chunkSize);
        if (this.tags[ci] === 1) ch.set(ITS_FILLER);
        this.chunks[ci] = ch;
        this.tags[ci] = 2;
      }
      ch.set(src.subarray(done, done + take), co);
      done += take;
    }
    this.pos = offset + done;
    if (this.pos > this.size) this.size = this.pos;
    return done;
  }
}

async function tryGetOpfsDir(hostId) {
  try {
    if (typeof navigator === "undefined" || !navigator.storage || !navigator.storage.getDirectory) return null;
    const root = await navigator.storage.getDirectory();
    const app = await root.getDirectoryHandle("arpanet-v1", { create: true });
    return await app.getDirectoryHandle(hostId, { create: true });
  } catch {
    return null;
  }
}

async function loadOneDisk(hostId, name, url, expectedRawSize, onProgress) {
  const dir = await tryGetOpfsDir(hostId);
  const doneKey = name + ".ready";
  if (dir) {
    try {
      const fh = await dir.getFileHandle(name, { create: false });
      const marker = await dir.getFileHandle(doneKey, { create: false });
      const mf = await marker.getFile();
      const txt = await mf.text();
      if (Number(txt) === expectedRawSize) {
        const sync = await fh.createSyncAccessHandle();
        if (sync.getSize() === expectedRawSize) {
          if (onProgress) onProgress(name, 1, 1, true);
          return new OpfsDisk(sync, expectedRawSize);
        }
        sync.close();
      }
    } catch {
      // Not cached yet
    }
  }

  // Fetch with progress tracking
  const resp = await fetch(url);
  if (!resp.ok) throw new Error("Failed to fetch " + url + ": " + resp.status);
  const totalBytes = Number(resp.headers.get("content-length") || 0);
  let loadedBytes = 0;

  const progressStream = new TransformStream({
    transform(chunk, controller) {
      loadedBytes += chunk.byteLength;
      if (onProgress) onProgress(name, loadedBytes, totalBytes || loadedBytes, false);
      controller.enqueue(chunk);
    }
  });
  const ds = new DecompressionStream("gzip");
  const reader = resp.body.pipeThrough(progressStream).pipeThrough(ds).getReader();
  const state = { buf: null, pos: 0 };

  const hdr = await readExact(reader, state, 20);
  const dv = new DataView(hdr.buffer, hdr.byteOffset, 20);
  const magic = String.fromCharCode(hdr[0], hdr[1], hdr[2], hdr[3]);
  if (magic !== "SDSK") throw new Error("Bad SDSK magic: " + magic);
  const fileSize = Number(dv.getBigUint64(4, true));
  const chunkSize = dv.getUint32(12, true);
  const numChunks = dv.getUint32(16, true);
  const tags = await readExact(reader, state, numChunks);

  if (dir) {
    try {
      const fh = await dir.getFileHandle(name, { create: true });
      const sync = await fh.createSyncAccessHandle();
      sync.truncate(fileSize);
      for (let i = 0; i < numChunks; i++) {
        const at = i * chunkSize;
        const writeLen = Math.min(chunkSize, fileSize - at);
        if (tags[i] === 0) {
          // OPFS truncate zero-fills; skip write for speed!
        } else if (tags[i] === 1) {
          sync.write(ITS_FILLER.subarray(0, writeLen), { at });
        } else {
          const ch = await readExact(reader, state, chunkSize);
          sync.write(ch.subarray(0, writeLen), { at });
        }
      }
      sync.flush();
      const mh = await dir.getFileHandle(doneKey, { create: true });
      const ms = await mh.createSyncAccessHandle();
      ms.truncate(0);
      ms.write(new TextEncoder().encode(String(fileSize)), { at: 0 });
      ms.flush();
      ms.close();
      return new OpfsDisk(sync, fileSize);
    } catch (e) {
      // Fall back to sparse memory if OPFS fails (e.g. quota)
      console.warn("OPFS failed for " + name + ", using sparse RAM:", e);
    }
  }

  const chunks = new Array(numChunks).fill(null);
  for (let i = 0; i < numChunks; i++) {
    if (tags[i] === 2) {
      chunks[i] = await readExact(reader, state, chunkSize);
    }
  }
  return new SparseMemDisk(fileSize, chunkSize, tags, chunks);
}

// ITS stores the year on its master file directory. TENEX 1.34 represents
// dates through 2576, but rejects calendar-clock dates after 1989.
function updateDiskDate(hostId, name, d) {
  const year = new Date().getFullYear();
  if (hostId === "mit-ai" && name === "rp03.0" && year >= 1965 && year <= 2027) {
    const at = 2499 * 8192;
    const b = new Uint8Array(64);
    if (d.read(b, at, b.length) !== b.length) return;
    const v = new DataView(b.buffer);
    let marker = 0n;
    for (const c of "M.F.D. ") marker = (marker << 6n) | BigInt(c.charCodeAt(0) - 32);
    const old = Number(v.getBigUint64(16, true));
    if (v.getBigUint64(40, true) === marker && old >= 1965 && old <= 2027) {
      v.setBigUint64(16, BigInt(year), true);
      d.write(b.subarray(16, 24), at + 16, 8);
    }
  }
  if (hostId === "bbn-tenex" && name === "pack4.3330" && year >= 1975 && year <= 2575) {
    const original = [0x29,0x6a,0x80,0x00,0x00,0x2e,0xc5,0x00,0x00];
    const limit = Math.floor((Date.UTC(2576, 0, 1) - Date.UTC(1858, 10, 17)) / 86400000);
    const word = limit * 262144;
    const max = new Uint8Array([
      original[0], original[1], original[2], original[3],
      (word & 15),
      (Math.floor(word / 268435456) & 255),
      (Math.floor(word / 1048576) & 255),
      (Math.floor(word / 4096) & 255),
      (Math.floor(word / 16) & 255),
    ]);
    for (const record of [0x295ad00, 0x5333100]) {
      const at = record + 1368;
      const b = new Uint8Array(9);
      if (d.read(b, at, 9) === 9 && original.every((x, i) => b[i] === x)) d.write(max, at, 9);
    }
  }
}

export async function createDiskRuntime(hostId, diskSpecs, onProgress) {
  // diskSpecs: [{ name: "pack0.3330", url: "...", rawBytes: 46192896 }, ...]
  const disks = new Map(); // "/sdsk/<name>" -> Disk
  const slots = [];        // slot index -> Disk

  for (const spec of diskSpecs) {
    const d = await loadOneDisk(hostId, spec.name, spec.url, spec.rawBytes, onProgress);
    updateDiskDate(hostId, spec.name, d);
    disks.set("/sdsk/" + spec.name, d);
  }

  return {
    open(path) {
      const d = disks.get(path);
      if (!d) return -1;
      d.pos = 0;
      const slot = slots.indexOf(d);
      if (slot >= 0) return slot;
      slots.push(d);
      return slots.length - 1;
    },
    size(slot) {
      const d = slots[slot];
      return d ? d.size : 0;
    },
    sizeByName(path) {
      const d = disks.get(path);
      return d ? d.size : -1;
    },
    seek(slot, offset, whence) {
      const d = slots[slot];
      if (!d) return -1;
      let next = d.pos;
      if (whence === 0) next = offset;
      else if (whence === 1) next = d.pos + offset;
      else if (whence === 2) next = d.size + offset;
      if (next < 0) return -1;
      d.pos = next;
      return 0;
    },
    tell(slot) {
      const d = slots[slot];
      return d ? d.pos : -1;
    },
    read(slot, heapU8, ptr, len) {
      const d = slots[slot];
      if (!d) return 0;
      return d.read(heapU8.subarray(ptr, ptr + len), d.pos, len);
    },
    write(slot, heapU8, ptr, len) {
      const d = slots[slot];
      if (!d) return 0;
      return d.write(heapU8.subarray(ptr, ptr + len), d.pos, len);
    },
    backendType() {
      const first = slots[0] || disks.values().next().value;
      return first instanceof OpfsDisk ? "OPFS" : "SparseRAM";
    }
  };
}
