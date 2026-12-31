#!/usr/bin/env bash
set -euo pipefail
source /workspace/arpanet-research/emsdk/emsdk_env.sh >/dev/null 2>&1
OUT=/workspace/lucasbot-repos/arpanet/wasm
python3 "$OUT/apply_patches.py"
if [ "$ONLY_PDP10" != "1" ]; then
echo "=== Building h316.wasm ==="
cd /workspace/arpanet-research/os-wasm
H316_SRCS=$(ls ./H316/h316_*.c | grep -v h316_udp.c | tr '\n' ' ')
emcc -std=gnu99 -O3 -DNDEBUG=1 -D_GNU_SOURCE -DHAVE_UTIME -Wno-incompatible-pointer-types \
  $H316_SRCS "$OUT/h316_sab_udp.c" \
  ./scp.c ./sim_console.c ./sim_fio.c ./sim_timer.c ./sim_sock.c ./sim_tmxr.c \
  ./sim_ether.c ./sim_tape.c ./sim_disk.c ./sim_serial.c ./sim_video.c ./sim_imd.c ./sim_card.c \
  -I . -I ./H316 -DVM_IMPTIP \
  -o "$OUT/h316.js" -lm \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createH316 \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=32MB -sSTACK_SIZE=2MB \
  -sEXPORTED_RUNTIME_METHODS='["FS","callMain"]' \
  -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 -sENVIRONMENT=web,worker,node
fi
echo "=== Building pdp10-ka.wasm ==="
cd /workspace/arpanet-research/ka-wasm
KA_SRCS=$(python3 -c 'import re; s="".join(open("makefile").readlines()[1553:1568]); print(" ".join(re.sub(r"\$\{(?:KA10D|PDP10D)\}", "PDP10", m) for m in re.findall(r"[^\s\\]+\.c", s)))')
emcc -std=gnu99 -O3 -DNDEBUG=1 -D_GNU_SOURCE -DHAVE_UTIME -Wno-incompatible-pointer-types \
  $KA_SRCS PDP10/ka10_sa10.c "$OUT/h316_sab_udp.c" \
  ./scp.c ./sim_console.c ./sim_fio.c ./sim_timer.c ./sim_sock.c ./sim_tmxr.c \
  ./sim_ether.c ./sim_tape.c ./sim_disk.c ./sim_serial.c ./sim_video.c ./sim_imd.c ./sim_card.c \
  -DKA=1 -DUSE_INT64 -DVM_IMPTIP -DUSE_SIM_CARD \
  -I . -I ./PDP10 -I ./H316 \
  -o "$OUT/pdp10-ka.js" -lm \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createPDP10 \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB -sSTACK_SIZE=4MB \
  -sEXPORTED_RUNTIME_METHODS='["FS","callMain"]' \
  -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 -sENVIRONMENT=web,worker,node
ls -lh "$OUT"/h316.* "$OUT"/pdp10-ka.*
