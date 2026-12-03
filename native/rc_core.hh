/*
RattleChat core, shared by the macOS CLI (rg.cc → legacy/bin/rg) and the browser
build (wasm.cc → web/wasm/rattlechat.wasm), so both decode, measure and draw
from exactly the same code. Wraps the official aicodix/rattlegram C++ encoder and
decoder (app/src/main/cpp, 0BSD).

Rx turns 16-bit PCM into JSON event lines (appended to Rx::out, one per line):
  level {rms, peak[, spec_hz, spec[200]]}, sync, message, ping, nope,
  preamble_fail, decode_fail, error.
*/
#pragma once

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

namespace rc {

static const int PAYLOAD_MAX = 170;

static inline bool rate_ok(int rate) {
	return rate == 8000 || rate == 16000 || rate == 32000 || rate == 44100 || rate == 48000;
}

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

template <int R> static void snr_of(DecoderInterface *d, float &acc, int &cnt) {
	acc = static_cast<Decoder<R> *>(d)->snr_acc;
	cnt = static_cast<Decoder<R> *>(d)->snr_cnt;
}

static float snr_db(DecoderInterface *d, int rate) {
	float acc = 0; int cnt = 0;
	switch (rate) {
		case 8000: snr_of<8000>(d, acc, cnt); break;
		case 16000: snr_of<16000>(d, acc, cnt); break;
		case 32000: snr_of<32000>(d, acc, cnt); break;
		case 44100: snr_of<44100>(d, acc, cnt); break;
		case 48000: snr_of<48000>(d, acc, cnt); break;
	}
	if (!cnt || acc <= 0) return -999;
	return 10 * std::log10(acc / cnt);
}

// Call sign: base37 (A-Z 0-9), max 9 chars, upper case.
static std::string sanitize_call(const std::string &call) {
	std::string cs;
	for (char c : call) {
		if (c >= 'a' && c <= 'z') c -= 32;
		if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) cs += c;
		if (cs.size() == 9) break;
	}
	return cs;
}

// Encode one frame (payload: n bytes, no NUL, n <= 170; n == 0 = ping) into pcm.
// Returns "" on success, otherwise an error message.
static std::string encode_pcm(std::vector<int16_t> &pcm, int rate, const std::string &call, int carrier, int noise, bool fancy,
		const uint8_t *msg, size_t n) {
	std::unique_ptr<EncoderInterface> enc(make_encoder(rate));
	if (!enc) return "unsupported rate " + std::to_string(rate);
	std::string cs = sanitize_call(call);
	if (cs.empty()) return "call sign must contain A-Z or 0-9";
	int max_carrier = rate == 8000 ? 3000 : (rate - 1600) / 2;
	if (carrier < 1000 || carrier > max_carrier)
		return "carrier " + std::to_string(carrier) + " Hz out of range 1000.." + std::to_string(max_carrier);
	if (noise < 0 || noise > 64) return "noise symbols out of range";
	if (n > size_t(PAYLOAD_MAX)) return "message longer than 170 bytes";
	uint8_t payload[PAYLOAD_MAX] = {0};
	for (size_t i = 0; i < n; ++i) {
		if (!msg[i]) return "message contains NUL byte";
		payload[i] = msg[i];
	}
	int symbol_length = (1280 * rate) / 8000;
	int extended_length = symbol_length + symbol_length / 8;
	std::vector<int16_t> buf(extended_length);
	pcm.clear();
	enc->configure(payload, reinterpret_cast<const int8_t *>(cs.c_str()), carrier, noise, fancy);
	while (enc->produce(buf.data(), 0))
		pcm.insert(pcm.end(), buf.begin(), buf.end());
	pcm.insert(pcm.end(), buf.begin(), buf.end()); // one trailing symbol of silence
	return "";
}

struct Rx {
	int rate;
	std::unique_ptr<DecoderInterface> dec;
	bool spectrum;
	bool levels = true;
	std::string out; // pending JSON event lines, '\n'-terminated
	std::vector<int16_t> hist; // recent samples for level/spectrum
	int since_spec = 0;
	DSP::FastFourierTransform<4096, DSP::Complex<float>, -1> fft;
	DSP::Complex<float> fin[4096], fout[4096];
	uint8_t payload[PAYLOAD_MAX];
	float cfo = 0;
	int32_t mode = 0;
	uint8_t call[9];

	explicit Rx(int r, bool spec) : rate(r), dec(make_decoder(r)), spectrum(spec) {}

	void emit(const std::string &s) { out += s; out += '\n'; }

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

	// feed exactly like the Android app: 20 ms chunks (n = rate / 50)
	void feed(const int16_t *x, int n) {
		hist.insert(hist.end(), x, x + n);
		if (hist.size() > 8192) hist.erase(hist.begin(), hist.end() - 8192);
		since_spec += n;
		if (since_spec >= rate / 12) { since_spec = 0; if (levels) level_and_spectrum(); }
		if (dec->feed(x, n, 0))
			handle(dec->process());
	}
};

} // namespace rc
