# Builds ../bin/rg from the official Rattlegram C++ core in ../vendor/rattlegram.
# decoder_snr.hh is decoder.hh plus a public Es/N0 accumulator (snr_acc/snr_cnt);
# the patch fails loudly if upstream changes the lines it hooks.

RG_CPP = ../vendor/rattlegram/app/src/main/cpp
CXX = clang++ -stdlib=libc++ -mcpu=apple-m1
CXXFLAGS = -std=c++17 -W -Wall -Wno-unused-parameter -Wno-reorder-ctor -O3 -ffast-math -fno-exceptions -fno-rtti -Ibuild -I$(RG_CPP)

all: ../bin/rg

build/decoder_snr.hh: $(RG_CPP)/decoder.hh
	mkdir -p build
	perl -0pe ' \
	  s/\npublic:\n\tDecoder\(\)/\npublic:\n\tfloat snr_acc = 0;\n\tint snr_cnt = 0;\n\n\tDecoder()/ or die "hook 1 missing\n"; \
	  s/float pre = precision\(\);/float pre = precision();\n\t\tsnr_acc += pre;\n\t\t++snr_cnt;/ or die "hook 2 missing\n"; \
	  s/symbol_number = -1;/symbol_number = -1;\n\t\t\t\tsnr_acc = 0;\n\t\t\t\tsnr_cnt = 0;/ or die "hook 3 missing\n"; \
	' $< > $@.tmp && mv $@.tmp $@

../bin/rg: rg.cc build/decoder_snr.hh
	mkdir -p ../bin
	$(CXX) $(CXXFLAGS) $< -o $@

clean:
	rm -rf build ../bin/rg

.PHONY: all clean
