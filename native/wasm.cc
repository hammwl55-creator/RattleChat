/*
Browser build of the RattleChat core (rc_core.hh): the same Rattlegram encoder,
decoder, level meter and spectrum as legacy/bin/rg, exported as plain C for
web/modem-worker.js. Strings cross as NUL-terminated UTF-8, audio as int16.
*/
#include <emscripten/emscripten.h>
#include "rc_core.hh"

using namespace rc;

static std::vector<int16_t> tx_pcm;
static std::string tx_err;

extern "C" {

// ---- RX ----
EMSCRIPTEN_KEEPALIVE Rx *rc_rx_new(int rate, int spectrum, int levels) {
	if (!rate_ok(rate)) return nullptr;
	Rx *rx = new Rx(rate, spectrum != 0);
	rx->levels = levels != 0;
	return rx;
}
EMSCRIPTEN_KEEPALIVE void rc_rx_free(Rx *rx) { delete rx; }
EMSCRIPTEN_KEEPALIVE int rc_rx_chunk(Rx *rx) { return rx->rate / 50; }
// Feed n samples (any n; the caller sends 20 ms chunks). Returns the JSON event
// lines produced, valid until the next call on this Rx.
EMSCRIPTEN_KEEPALIVE const char *rc_rx_feed(Rx *rx, const int16_t *x, int n) {
	rx->out.clear();
	rx->feed(x, n);
	return rx->out.c_str();
}

// ---- TX ----
// Returns the number of samples (read them with rc_tx_pcm), or -1 (see rc_tx_error).
EMSCRIPTEN_KEEPALIVE int rc_encode(int rate, const char *call, int carrier, int noise, int fancy, const uint8_t *msg, int n) {
	tx_err = encode_pcm(tx_pcm, rate, call, carrier, noise, fancy != 0, msg, n < 0 ? 0 : size_t(n));
	if (!tx_err.empty()) { tx_pcm.clear(); return -1; }
	return int(tx_pcm.size());
}
EMSCRIPTEN_KEEPALIVE const int16_t *rc_tx_pcm() { return tx_pcm.data(); }
EMSCRIPTEN_KEEPALIVE const char *rc_tx_error() { return tx_err.c_str(); }
EMSCRIPTEN_KEEPALIVE void rc_tx_free() { std::vector<int16_t>().swap(tx_pcm); }

}
