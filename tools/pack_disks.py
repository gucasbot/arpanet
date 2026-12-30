#!/usr/bin/env python3
"""Convert raw SIMH disk images into gzipped sparse chunk files (.sdsk.gz).
Format (uncompressed .sdsk):
  [0..3]   magic b"SDSK"
  [4..11]  uint64 LE file_size
  [12..15] uint32 LE chunk_size (65536)
  [16..19] uint32 LE num_chunks
  [20 .. 20+num_chunks-1] uint8 tags:
      0 = all zeros
      1 = ITS RP03 unused-track filler (0xdc 0xca 0xdc 0xca 0x0c 0x00 0x00 0x00 repeated)
      2 = raw chunk data follows
  [...]    concatenated raw chunks (each chunk_size bytes; last chunk padded to chunk_size)
"""
import os, sys, struct, gzip, json

CHUNK = 65536
ZERO_CHUNK = b"\x00" * CHUNK
ITS_FILLER = b"\xdc\xca\xdc\xca\x0c\x00\x00\x00" * (CHUNK // 8)

def pack_one(src, dst):
    size = os.path.getsize(src)
    nchunks = (size + CHUNK - 1) // CHUNK
    tags = bytearray(nchunks)
    data_chunks = []
    n_zero = n_fill = n_data = 0
    with open(src, "rb") as f:
        for i in range(nchunks):
            b = f.read(CHUNK)
            if len(b) < CHUNK:
                b = b + b"\x00" * (CHUNK - len(b))
            if b == ZERO_CHUNK:
                tags[i] = 0
                n_zero += 1
            elif b == ITS_FILLER:
                tags[i] = 1
                n_fill += 1
            else:
                tags[i] = 2
                data_chunks.append(b)
                n_data += 1
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with gzip.open(dst, "wb", compresslevel=6) as out:
        out.write(struct.pack("<4sQII", b"SDSK", size, CHUNK, nchunks))
        out.write(tags)
        for c in data_chunks:
            out.write(c)
    gz_size = os.path.getsize(dst)
    ram_bytes = n_data * CHUNK
    return {
        "file": os.path.basename(dst),
        "rawBytes": size,
        "ramBytes": ram_bytes,
        "gzBytes": gz_size,
        "chunks": nchunks,
        "zeroChunks": n_zero,
        "fillerChunks": n_fill,
        "dataChunks": n_data,
    }

HOSTS = {
    "bbn-tenex": [
        ("/workspace/arpanet-research/images-dl/x-bbn-tenex-2/media/pack0.3330", "bbn-tenex/pack0.3330.sdsk.gz"),
        ("/workspace/arpanet-research/images-dl/x-bbn-tenex-2/media/pack1.3330", "bbn-tenex/pack1.3330.sdsk.gz"),
        ("/workspace/arpanet-research/images-dl/x-bbn-tenex-2/media/pack2.3330", "bbn-tenex/pack2.3330.sdsk.gz"),
        ("/workspace/arpanet-research/images-dl/x-bbn-tenex-2/media/pack3.3330", "bbn-tenex/pack3.3330.sdsk.gz"),
        ("/workspace/arpanet-research/images-dl/x-bbn-tenex-2/media/pack4.3330", "bbn-tenex/pack4.3330.sdsk.gz"),
    ],
    "mit-ai": [
        ("/workspace/arpanet-research/images-dl/x-mit-ai/media/rp03.0", "mit-ai/rp03.0.sdsk.gz"),
        ("/workspace/arpanet-research/images-dl/x-mit-ai/media/rp03.1", "mit-ai/rp03.1.sdsk.gz"),
        ("/workspace/arpanet-research/images-dl/x-mit-ai/media/rp03.2", "mit-ai/rp03.2.sdsk.gz"),
        ("/workspace/arpanet-research/images-dl/x-mit-ai/media/rp03.3", "mit-ai/rp03.3.sdsk.gz"),
    ],
    "su-ai": [
        ("/workspace/arpanet-research/images-dl/x-su-ai/media/SYS000.ckd", "su-ai/SYS000.ckd.sdsk.gz"),
        ("/workspace/arpanet-research/images-dl/x-su-ai/media/SYS001.ckd", "su-ai/SYS001.ckd.sdsk.gz"),
        ("/workspace/arpanet-research/images-dl/x-su-ai/media/SYS002.ckd", "su-ai/SYS002.ckd.sdsk.gz"),
    ],
}

OUT = "/workspace/lucasbot-repos/arpanet/disks"
summary = {}
for host, files in HOSTS.items():
    items = []
    for src, rel in files:
        info = pack_one(src, os.path.join(OUT, rel))
        items.append(info)
    tot_raw = sum(x["rawBytes"] for x in items)
    tot_ram = sum(x["ramBytes"] for x in items)
    tot_gz = sum(x["gzBytes"] for x in items)
    summary[host] = {"rawMB": round(tot_raw/1e6, 2), "ramMB": round(tot_ram/1e6, 2), "gzMB": round(tot_gz/1e6, 2), "files": items}
    print(f"{host:10s}: raw={tot_raw/1e6:6.1f} MB -> RAM={tot_ram/1e6:6.1f} MB, download(gz)={tot_gz/1e6:5.1f} MB")

# Also copy tiny boot files (rlrmon, dskdmp.rim, SYSTEM.DMP.K17)
import shutil
shutil.copy("/workspace/arpanet-research/tenex-zoo/seed/system-c/rlrmon.bbn-system-c", os.path.join(OUT, "bbn-tenex/rlrmon.bbn-system-c"))
shutil.copy("/workspace/arpanet-research/images-dl/x-mit-ai/media/dskdmp.rim", os.path.join(OUT, "mit-ai/dskdmp.rim"))
shutil.copy("/workspace/arpanet-research/images-dl/x-su-ai/media/SYSTEM.DMP.K17", os.path.join(OUT, "su-ai/SYSTEM.DMP.K17"))
open(os.path.join(OUT, "manifest.json"), "w").write(json.dumps(summary, indent=2))
