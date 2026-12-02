/*
rg: command-line front end to the official Rattlegram COFDM encoder/decoder
(aicodix/rattlegram app/src/main/cpp), for macOS.

  rg encode [--rate N] [--call CALL] [--carrier HZ] [--noise N] [--fancy] [--out FILE|-]
      Reads the message (UTF-8, max 170 bytes) from stdin; empty = ping.
      Writes a 16-bit mono WAV to FILE (default: stdout).

  rg decode [--rate N] [--spectrum]
      Reads raw signed 16-bit little-endian mono PCM at RATE from stdin, forever.
      Writes one JSON object per line to stdout for every event.

  rg decode-wav FILE
      Decodes a 16-bit mono WAV file (any of the supported rates) and exits.
*/

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cstdint>
#include <cmath>
#include <string>
#include <vector>
#include <algorithm>
#include <memory>

#define assert(expr) do {} while (0)
#include "encoder.hh"
#include "decoder_snr.hh" // decoder.hh with an Es/N0 accumulator added at build time

static const int PAYLOAD_MAX = 170;

static void json_str(std::string &out, const char *s, size_t n) {
	out += '"';
	for (size_t i = 0; i < n; ++i) {
		unsigned char c = s[i];
		if (c == '"' || c == '\\') { out += '\\'; out += c; }
		else if (c == '\n') out += "\\n";
		else if (c == '\r') out += "\\r";
		else if (c == '\t') out += "\\t";
		else if (c < 0x20) { char b[8]; snprintf(b, sizeof b, "\\u%04x", c); out += b; }
		else out += c;
	}
	out += '"';
}

static std::string trim_call(const uint8_t *call) {
	std::string s(reinterpret_cast<const char *>(call), 9);
	size_t a = s.find_first_not_of(' ');
	size_t b = s.find_last_not_of(' ');
	return a == std::string::npos ? "" : s.substr(a, b - a + 1);
}

// Drop bytes of a trailing UTF-8 sequence cut short by the 170-byte limit.
static size_t utf8_clip(const uint8_t *p, size_t n) {
	size_t i = n;
	int back = 0;
	while (i > 0 && back < 4 && (p[i - 1] & 0xC0) == 0x80) { --i; ++back; }
	if (i == 0) return n;
	uint8_t lead = p[i - 1];
	int need = (lead & 0x80) == 0 ? 1 : (lead & 0xE0) == 0xC0 ? 2 : (lead & 0xF0) == 0xE0 ? 3 : (lead & 0xF8) == 0xF0 ? 4 : 1;
	if (back + 1 < need) return i - 1;
	return n;
}

static EncoderInterface *make_encoder(int rate) {
	switch (rate) {
		case 8000: return new Encoder<8000>();
		case 16000: return new Encoder<16000>();
		case 32000: return new Encoder<32000>();
		case 44100: return new Encoder<44100>();
		case 48000: return new Encoder<48000>();
	}
	return nullptr;
}

static DecoderInterface *make_decoder(int rate) {
	switch (rate) {
		case 8000: return new Decoder<8000>();
		case 16000: return new Decoder<16000>();
		case 32000: return new Decoder<32000>();
		case 44100: return new Decoder<44100>();
		case 48000: return new Decoder<48000>();
	}
	return nullptr;
}

static float snr_db(DecoderInterface *d, int rate) {
	float acc = 0; int cnt = 0;
	switch (rate) {
		case 8000: acc = static_cast<Decoder<8000> *>(d)->snr_acc; cnt = static_cast<Decoder<8000> *>(d)->snr_cnt; break;
		case 16000: acc = static_cast<Decoder<16000> *>(d)->snr_acc; cnt = static_cast<Decoder<16000> *>(d)->snr_cnt; break;
		case 32000: acc = static_cast<Decoder<32000> *>(d)->snr_acc; cnt = static_cast<Decoder<32000> *>(d)->snr_cnt; break;
		case 44100: acc = static_cast<Decoder<44100> *>(d)->snr_acc; cnt = static_cast<Decoder<44100> *>(d)->snr_cnt; break;
		case 48000: acc = static_cast<Decoder<48000> *>(d)->snr_acc; cnt = static_cast<Decoder<48000> *>(d)->snr_cnt; break;
	}
	if (!cnt || acc <= 0) return -999;
	return 10 * std::log10(acc / cnt);
}

static void put_le16(FILE *f, uint16_t v) { fputc(v & 255, f); fputc(v >> 8, f); }
static void put_le32(FILE *f, uint32_t v) { put_le16(f, v & 0xffff); put_le16(f, v >> 16); }

static int cmd_encode(int argc, char **argv) {
	int rate = 48000, carrier = 1500, noise = 6;
	bool fancy = false;
	std::string call = "ANONYMOUS", out = "-";
	for (int i = 0; i < argc; ++i) {
		std::string a = argv[i];
		auto next = [&]() -> const char * { if (i + 1 >= argc) { fprintf(stderr, "missing value for %s\n", a.c_str()); exit(2); } return argv[++i]; };
		if (a == "--rate") rate = atoi(next());
		else if (a == "--call") call = next();
		else if (a == "--carrier") carrier = atoi(next());
		else if (a == "--noise") noise = atoi(next());
		else if (a == "--fancy") fancy = true;
		else if (a == "--out") out = next();
		else { fprintf(stderr, "unknown option %s\n", a.c_str()); return 2; }
	}
	std::unique_ptr<EncoderInterface> enc(make_encoder(rate));
	if (!enc) { fprintf(stderr, "unsupported rate %d\n", rate); return 2; }

	// Call sign: base37 (A-Z 0-9), max 9 chars, upper case.
	std::string cs;
	for (char c : call) {
		if (c >= 'a' && c <= 'z') c -= 32;
		if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) cs += c;
		if (cs.size() == 9) break;
	}
	if (cs.empty()) { fprintf(stderr, "call sign must contain A-Z or 0-9\n"); return 2; }
	int max_carrier = rate == 8000 ? 3000 : (rate - 1600) / 2;
	if (carrier < 1000 || carrier > max_carrier) { fprintf(stderr, "carrier %d Hz out of range 1000..%d\n", carrier, max_carrier); return 2; }
	if (noise < 0 || noise > 64) { fprintf(stderr, "noise symbols out of range\n"); return 2; }

	uint8_t payload[PAYLOAD_MAX + 1] = {0};
	size_t n = fread(payload, 1, PAYLOAD_MAX + 1, stdin);
	if (n > PAYLOAD_MAX) { fprintf(stderr, "message longer than %d bytes\n", PAYLOAD_MAX); return 3; }
	while (n && (payload[n - 1] == '\n' || payload[n - 1] == '\r')) payload[--n] = 0;
	for (size_t i = 0; i < n; ++i) if (!payload[i]) { fprintf(stderr, "message contains NUL byte\n"); return 3; }

	int symbol_length = (1280 * rate) / 8000;
	int extended_length = symbol_length + symbol_length / 8;
	std::vector<int16_t> pcm, buf(extended_length);
	enc->configure(payload, reinterpret_cast<const int8_t *>(cs.c_str()), carrier, noise, fancy);
	while (enc->produce(buf.data(), 0))
		pcm.insert(pcm.end(), buf.begin(), buf.end());
	pcm.insert(pcm.end(), buf.begin(), buf.end()); // one trailing symbol of silence

	FILE *f = out == "-" ? stdout : fopen(out.c_str(), "wb");
	if (!f) { perror(out.c_str()); return 1; }
	uint32_t bytes = pcm.size() * 2;
	fwrite("RIFF", 1, 4, f); put_le32(f, 36 + bytes); fwrite("WAVEfmt ", 1, 8, f);
	put_le32(f, 16); put_le16(f, 1); put_le16(f, 1); put_le32(f, rate); put_le32(f, rate * 2); put_le16(f, 2); put_le16(f, 16);
	fwrite("data", 1, 4, f); put_le32(f, bytes);
	fwrite(pcm.data(), 2, pcm.size(), f);
	fflush(f);
	if (f != stdout) fclose(f);
	fprintf(stderr, "encoded %zu bytes as %s, %.2f s at %d Hz, carrier %d Hz\n", n, cs.c_str(), pcm.size() / double(rate), rate, carrier);
	return 0;
}

struct Rx {
	int rate;
	std::unique_ptr<DecoderInterface> dec;
	bool spectrum;
	bool levels = true;
	std::vector<int16_t> hist; // recent samples for level/spectrum
	int since_spec = 0;
	DSP::FastFourierTransform<4096, DSP::Complex<float>, -1> fft;
	DSP::Complex<float> fin[4096], fout[4096];
	uint8_t payload[PAYLOAD_MAX];
	float cfo = 0;
	int32_t mode = 0;
	uint8_t call[9];

	explicit Rx(int r, bool spec) : rate(r), dec(make_decoder(r)), spectrum(spec) {}

	void emit(const std::string &s) { fputs(s.c_str(), stdout); fputc('\n', stdout); fflush(stdout); }

	std::string head(const char *type) {
		char b[160];
		dec->staged(&cfo, &mode, call);
		std::string c = trim_call(call);
		std::string s = "{\"type\":\"";
		s += type; s += "\",\"call\":";
		json_str(s, c.data(), c.size());
		snprintf(b, sizeof b, ",\"mode\":%d,\"cfo\":%.1f", mode, cfo);
		s += b;
		return s;
	}

	void level_and_spectrum() {
		// level over the last 80 ms, spectrum over the last 4096 samples (Hann window)
		int nlev = std::min<int>(hist.size(), rate / 12);
		double sum = 0; int peak = 0;
		for (int i = hist.size() - nlev; i < (int) hist.size(); ++i) {
			sum += double(hist[i]) * hist[i];
			peak = std::max(peak, std::abs((int) hist[i]));
		}
		double rms = nlev ? std::sqrt(sum / nlev) / 32768 : 0;
		char b[96];
		snprintf(b, sizeof b, "{\"type\":\"level\",\"rms\":%.1f,\"peak\":%.1f",
			rms > 0 ? 20 * std::log10(rms) : -120.0, peak > 0 ? 20 * std::log10(peak / 32768.0) : -120.0);
		std::string s = b;
		if (spectrum && hist.size() >= 4096) {
			int off = hist.size() - 4096;
			for (int i = 0; i < 4096; ++i) {
				float w = 0.5f - 0.5f * std::cos(2 * float(M_PI) * i / 4095);
				fin[i] = DSP::Complex<float>(w * hist[off + i] / 32768.f, 0);
			}
			fft(fout, fin);
			// 0..4000 Hz in 200 bands, dBFS (approx)
			const int bands = 200;
			double hz_per_bin = double(rate) / 4096;
			s += ",\"spec_hz\":4000,\"spec\":[";
			for (int k = 0; k < bands; ++k) {
				int b0 = int((k * 20.0) / hz_per_bin), b1 = std::max(b0 + 1, int(((k + 1) * 20.0) / hz_per_bin));
				float p = 0;
				for (int j = b0; j < b1 && j < 2048; ++j) p = std::max(p, norm(fout[j]));
				float db = p > 0 ? 10 * std::log10(p / (1024.f * 1024.f)) : -120;
				snprintf(b, sizeof b, k ? ",%.0f" : "%.0f", std::max(-120.f, db));
				s += b;
			}
			s += "]";
		}
		s += "}";
		emit(s);
	}

	void handle(int status) {
		switch (status) {
			case STATUS_OKAY: break;
			case STATUS_FAIL: emit("{\"type\":\"preamble_fail\"}"); break;
			case STATUS_NOPE: emit(head("nope") + "}"); break;
			case STATUS_PING: emit(head("ping") + "}"); break;
			case STATUS_HEAP: emit("{\"type\":\"error\",\"error\":\"heap\"}"); break;
			case STATUS_SYNC: emit(head("sync") + "}"); break;
			case STATUS_DONE: {
				int flips = dec->fetch(payload);
				std::string s = head(flips < 0 ? "decode_fail" : "message");
				char b[64];
				float snr = snr_db(dec.get(), rate);
				if (snr > -900) { snprintf(b, sizeof b, ",\"snr\":%.1f", snr); s += b; }
				if (flips >= 0) {
					size_t n = 0;
					while (n < PAYLOAD_MAX && payload[n]) ++n;
					n = utf8_clip(payload, n);
					snprintf(b, sizeof b, ",\"flips\":%d,\"text\":", flips);
					s += b;
					json_str(s, reinterpret_cast<const char *>(payload), n);
				}
				emit(s + "}");
				break;
			}
		}
	}

	// feed exactly like the Android app: 20 ms chunks
	void feed(const int16_t *x, int n) {
		hist.insert(hist.end(), x, x + n);
		if (hist.size() > 8192) hist.erase(hist.begin(), hist.end() - 8192);
		since_spec += n;
		if (since_spec >= rate / 12) { since_spec = 0; if (levels) level_and_spectrum(); }
		if (dec->feed(x, n, 0))
			handle(dec->process());
	}
};

static int cmd_decode(int argc, char **argv) {
	int rate = 48000;
	bool spec = false;
	for (int i = 0; i < argc; ++i) {
		std::string a = argv[i];
		if (a == "--rate" && i + 1 < argc) rate = atoi(argv[++i]);
		else if (a == "--spectrum") spec = true;
		else { fprintf(stderr, "unknown option %s\n", a.c_str()); return 2; }
	}
	if (!make_decoder(rate)) { fprintf(stderr, "unsupported rate %d\n", rate); return 2; }
	Rx rx(rate, spec);
	rx.emit("{\"type\":\"ready\",\"rate\":" + std::to_string(rate) + "}");
	const int chunk = rate / 50;
	std::vector<int16_t> buf(chunk);
	size_t have = 0;
	for (;;) {
		size_t got = fread(reinterpret_cast<uint8_t *>(buf.data()) + have, 1, chunk * 2 - have, stdin);
		if (!got) break;
		have += got;
		if (have == size_t(chunk * 2)) { rx.feed(buf.data(), chunk); have = 0; }
	}
	return 0;
}

static int cmd_decode_wav(int argc, char **argv) {
	if (argc != 1) { fprintf(stderr, "usage: rg decode-wav FILE\n"); return 2; }
	FILE *f = fopen(argv[0], "rb");
	if (!f) { perror(argv[0]); return 1; }
	uint8_t h[12];
	if (fread(h, 1, 12, f) != 12 || memcmp(h, "RIFF", 4) || memcmp(h + 8, "WAVE", 4)) { fprintf(stderr, "not a WAV file\n"); return 1; }
	int rate = 0, chans = 0, bits = 0;
	for (;;) {
		uint8_t c[8];
		if (fread(c, 1, 8, f) != 8) { fprintf(stderr, "no data chunk\n"); return 1; }
		uint32_t len = c[4] | c[5] << 8 | c[6] << 16 | uint32_t(c[7]) << 24;
		if (!memcmp(c, "fmt ", 4)) {
			std::vector<uint8_t> fmt(len);
			if (fread(fmt.data(), 1, len, f) != len) return 1;
			chans = fmt[2] | fmt[3] << 8;
			rate = fmt[4] | fmt[5] << 8 | fmt[6] << 16 | fmt[7] << 24;
			bits = fmt[14] | fmt[15] << 8;
		} else if (!memcmp(c, "data", 4)) {
			break;
		} else {
			fseek(f, len + (len & 1), SEEK_CUR);
		}
	}
	if (chans != 1 || bits != 16 || !make_decoder(rate)) { fprintf(stderr, "need 16-bit mono WAV at 8000/16000/32000/44100/48000 Hz\n"); return 1; }
	Rx rx(rate, false);
	rx.levels = false;
	const int chunk = rate / 50;
	std::vector<int16_t> buf(chunk);
	size_t n;
	while ((n = fread(buf.data(), 2, chunk, f)) > 0) {
		std::fill(buf.begin() + n, buf.end(), 0);
		rx.feed(buf.data(), chunk);
	}
	// flush with a second of silence so the last frame completes
	std::fill(buf.begin(), buf.end(), 0);
	for (int i = 0; i < 50; ++i) rx.feed(buf.data(), chunk);
	fclose(f);
	return 0;
}

int main(int argc, char **argv) {
	if (argc >= 2 && !strcmp(argv[1], "encode")) return cmd_encode(argc - 2, argv + 2);
	if (argc >= 2 && !strcmp(argv[1], "decode")) return cmd_decode(argc - 2, argv + 2);
	if (argc >= 2 && !strcmp(argv[1], "decode-wav")) return cmd_decode_wav(argc - 2, argv + 2);
	fprintf(stderr,
		"usage:\n"
		"  rg encode [--rate 48000] [--call CALL] [--carrier 1500] [--noise 6] [--fancy] [--out FILE|-]  < message\n"
		"  rg decode [--rate 48000] [--spectrum]   < raw s16le mono PCM   (JSON lines out)\n"
		"  rg decode-wav FILE.wav\n");
	return 2;
}
