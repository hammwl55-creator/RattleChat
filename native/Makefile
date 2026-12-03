# RattleChat native builds from the official Rattlegram C++ core in ../vendor/rattlegram.
#   make rg     ../legacy/bin/rg       macOS CLI used by the legacy Node + sox version
#   make wasm   ../web/wasm/rattlechat.{js,wasm}   browser build (needs Emscripten: brew install emscripten)
# Both compile rc_core.hh, so decoding, level and spectrum output are the same code.
# decoder_snr.hh is decoder.hh plus a public Es/N0 accumulator (snr_acc/snr_cnt);
# the patch fails loudly if upstream changes the lines it hooks.

RG_CPP = ../vendor/rattlegram/app/src/main/cpp
COMMON = -std=c++17 -W -Wall -Wno-unused-parameter -Wno-reorder-ctor -O3 -ffast-math -fno-exceptions -fno-rtti -Ibuild -I$(RG_CPP)
CXX = clang++ -stdlib=libc++ -mcpu=apple-m1
EMXX = em++
WASM_OUT = ../web/wasm
WASM_FLAGS = -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=RattleChatCore -sENVIRONMENT=worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=33554432 -sSTACK_SIZE=1048576 -sFILESYSTEM=0 \
  -sEXPORTED_FUNCTIONS=_malloc,_free -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,UTF8ToString

all: rg

rg: ../legacy/bin/rg
wasm: $(WASM_OUT)/rattlechat.js

build/decoder_snr.hh: $(RG_CPP)/decoder.hh
	mkdir -p build
	perl -0pe ' \
	  s/\npublic:\n\tDecoder\(\)/\npublic:\n\tfloat snr_acc = 0;\n\tint snr_cnt = 0;\n\n\tDecoder()/ or die "hook 1 missing\n"; \
	  s/float pre = precision\(\);/float pre = precision();\n\t\tsnr_acc += pre;\n\t\t++snr_cnt;/ or die "hook 2 missing\n"; \
	  s/symbol_number = -1;/symbol_number = -1;\n\t\t\t\tsnr_acc = 0;\n\t\t\t\tsnr_cnt = 0;/ or die "hook 3 missing\n"; \
	' $< > $@.tmp && mv $@.tmp $@

../legacy/bin/rg: rg.cc rc_core.hh build/decoder_snr.hh
	mkdir -p ../legacy/bin
	$(CXX) $(COMMON) $< -o $@

$(WASM_OUT)/rattlechat.js: wasm.cc rc_core.hh build/decoder_snr.hh
	mkdir -p $(WASM_OUT)
	$(EMXX) $(COMMON) $(WASM_FLAGS) $< -o $@

clean:
	rm -rf build ../legacy/bin/rg

.PHONY: all rg wasm clean
