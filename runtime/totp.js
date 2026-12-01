'use strict';
/**
 * totp(secretOrUri[, atMs]) — the current RFC 6238 time-based one-time code.
 *
 * Two-factor flows were "untestable from an API harness" only because a test
 * could not produce the code: the secret is right there in the setup response.
 * This is the authenticator app's half of the exchange, so a suite can enrol an
 * authenticator, log in, answer the challenge and prove the second factor is
 * actually demanded.
 *
 * Accepts a bare base32 secret (SHA1, 6 digits, 30 s — the authenticator
 * defaults) or an otpauth://totp/… URI, whose digits / period / algorithm
 * parameters override those defaults, so a server configured with 8 digits or a
 * 60 s step still gets the right code. `atMs` (default now) is for vectors.
 *
 * SELF-CONTAINED ON PURPOSE: the node generator emits this function's own source
 * inline (Function.prototype.toString), so a compiled test needs no dependency
 * on ikt-tools at run time. Nothing outside the function body may be used.
 */
function totp(secretOrUri, atMs) {
  const crypto = require('crypto');
  let secret = String(secretOrUri || '');
  let digits = 6;
  let period = 30;
  let algorithm = 'sha1';
  if (/^otpauth:\/\//i.test(secret)) {
    const url = new URL(secret);
    const p = url.searchParams;
    if (p.get('digits')) digits = parseInt(p.get('digits'), 10);
    if (p.get('period')) period = parseInt(p.get('period'), 10);
    if (p.get('algorithm')) algorithm = p.get('algorithm').toLowerCase().replace(/-/g, '');
    secret = p.get('secret') || '';
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secret.toUpperCase().replace(/[\s=-]/g, '');
  if (!clean) throw new Error('totp(): no secret');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) throw new Error(`totp(): "${ch}" is not a base32 character`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const counter = Math.floor((atMs === undefined || atMs === null ? Date.now() : atMs) / 1000 / period);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac(algorithm, Buffer.from(bytes)).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % Math.pow(10, digits)).padStart(digits, '0');
}

module.exports = { totp };
