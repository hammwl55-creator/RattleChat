/*
rg: command-line front end to the official Rattlegram COFDM encoder/decoder
(aicodix/rattlegram app/src/main/cpp), for macOS. Shares rc_core.hh with the
browser build (wasm.cc).

  rg encode [--rate N] [--call CALL] [--carrier HZ] [--noise N] [--fancy] [--out FILE|-]
      Reads the message (UTF-8, max 170 bytes) from stdin; empty = ping.
      Writes a 16-bit mono WAV to FILE (default: stdout).

  rg decode [--rate N] [--spectrum]
      Reads raw signed 16-bit little-endian mono PCM at RATE from stdin, forever.
      Writes one JSON object per line to stdout for every event.

  rg decode-wav FILE
      Decodes a 16-bit mono WAV file (any of the supported rates) and exits.
*/

#include "rc_core.hh"

using namespace rc;

static void put_le16(FILE *f, uint16_t v) { fputc(v & 255, f); fputc(v >> 8, f); }
static void put_le32(FILE *f, uint32_t v) { put_le16(f, v & 0xffff); put_le16(f, v >> 16); }

// print and clear the events an Rx produced
static void flush(Rx &rx) {
	if (rx.out.empty()) return;
	fputs(rx.out.c_str(), stdout);
	fflush(stdout);
	rx.out.clear();
}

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
	uint8_t payload[PAYLOAD_MAX + 1] = {0};
	size_t n = fread(payload, 1, PAYLOAD_MAX + 1, stdin);
	if (n > size_t(PAYLOAD_MAX)) { fprintf(stderr, "message longer than %d bytes\n", PAYLOAD_MAX); return 3; }
	while (n && (payload[n - 1] == '\n' || payload[n - 1] == '\r')) payload[--n] = 0;
	std::vector<int16_t> pcm;
	std::string err = encode_pcm(pcm, rate, call, carrier, noise, fancy, payload, n);
	if (!err.empty()) { fprintf(stderr, "%s\n", err.c_str()); return err.find("message") == 0 ? 3 : 2; }
	std::string cs = sanitize_call(call);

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

static int cmd_decode(int argc, char **argv) {
	int rate = 48000;
	bool spec = false;
	for (int i = 0; i < argc; ++i) {
		std::string a = argv[i];
		if (a == "--rate" && i + 1 < argc) rate = atoi(argv[++i]);
		else if (a == "--spectrum") spec = true;
		else { fprintf(stderr, "unknown option %s\n", a.c_str()); return 2; }
	}
	if (!rate_ok(rate)) { fprintf(stderr, "unsupported rate %d\n", rate); return 2; }
	Rx rx(rate, spec);
	rx.emit("{\"type\":\"ready\",\"rate\":" + std::to_string(rate) + "}");
	flush(rx);
	const int chunk = rate / 50;
	std::vector<int16_t> buf(chunk);
	size_t have = 0;
	for (;;) {
		size_t got = fread(reinterpret_cast<uint8_t *>(buf.data()) + have, 1, chunk * 2 - have, stdin);
		if (!got) break;
		have += got;
		if (have == size_t(chunk * 2)) { rx.feed(buf.data(), chunk); flush(rx); have = 0; }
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
	if (chans != 1 || bits != 16 || !rate_ok(rate)) { fprintf(stderr, "need 16-bit mono WAV at 8000/16000/32000/44100/48000 Hz\n"); return 1; }
	Rx rx(rate, false);
	rx.levels = false;
	const int chunk = rate / 50;
	std::vector<int16_t> buf(chunk);
	size_t n;
	while ((n = fread(buf.data(), 2, chunk, f)) > 0) {
		std::fill(buf.begin() + n, buf.end(), 0);
		rx.feed(buf.data(), chunk);
		flush(rx);
	}
	// flush with a second of silence so the last frame completes
	std::fill(buf.begin(), buf.end(), 0);
	for (int i = 0; i < 50; ++i) { rx.feed(buf.data(), chunk); flush(rx); }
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
