'use strict';
// totp(secretOrUri[, atMs]) — the authenticator app's half of a 2FA exchange.
//
// A consumer's suite carried the comment "2FA flows (cannot complete without
// email/TOTP code — test error paths)" for months while the setup response handed
// it the secret: nothing proved a TOTP user could log in, or that a login without
// the second factor was refused. The code was the only missing piece.
const { execSync } = require('child_process');
const ikt = require('../src');
const { totp } = require('../runtime/totp');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

console.log('IKT totp() builtin test\n');

// RFC 6238 Appendix B vectors (SHA1, key "12345678901234567890", 8 digits).
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // base32 of the ASCII key
const uri = (t) => `otpauth://totp/x?secret=${RFC_SECRET}&digits=8&period=30&algorithm=SHA1`;
const vectors = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
for (const [t, code] of vectors) {
  check(`runtime: RFC 6238 vector at t=${t}`, totp(uri(t), t * 1000) === code, totp(uri(t), t * 1000));
}
check('runtime: bare secret defaults to 6 digits', totp(RFC_SECRET, 59000) === '287082');
check('runtime: lower-case / padded secrets are accepted', totp(RFC_SECRET.toLowerCase() + '====', 59000) === '287082');
let threw = false;
try { totp('not base32!', 0); } catch { threw = true; }
check('runtime: a non-base32 secret throws instead of producing a code', threw);

const ACTIONS = [{ id: 'auth-login', version: '1.0.0', method: 'POST', path: '/auth/login', pathParams: [], hasBody: true }];
const SOURCE = `
suite mfa {
  test "code" [auth-login] {
    code = totp("${RFC_SECRET}", 59000)
    assert.equal(code, "287082")
  }
}
`;
function compile(lang) {
  const r = ikt.compile(SOURCE, { lang, displayName: 'Mfa', actions: ACTIONS });
  if (r.errors && r.errors.length) throw new Error(`${lang}: ${r.errors.map(e => e.message).join('; ')}`);
  return r.code;
}

const node = compile('node');
const m = node.match(/code = (\(function totp[\s\S]*?\}\)\(['"]GEZ[^)]*\));/);
check('node: emits the runtime function inline (no package dependency)', !!m && !node.includes("require('ikt-tools"));
if (m) {
  // eslint-disable-next-line no-eval
  const value = eval(m[1]);
  check('node: the emitted expression evaluates to the RFC code', value === '287082', value);
}

const python = compile('python');
check('python: defines the _ikt_totp helper', python.includes('def _ikt_totp(secret_or_uri, at_ms=None):'));
check('python: calls it', python.includes('_ikt_totp("GEZ'));
let py = null;
try { py = execSync('python3 -', { input: python.match(/def _ikt_totp[\s\S]*?return str\(code\)\.zfill\(digits\)\n/)[0] + `\nprint(_ikt_totp("${RFC_SECRET}", 59000))\n`, encoding: 'utf8' }).trim(); } catch (e) { py = `error: ${e.message}`; }
check('python: the emitted helper produces the RFC code', py === '287082', py);

const bash = compile('bash');
check('bash: uses oathtool', bash.includes('oathtool --totp -b'));

if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
console.log('\nAll totp() checks passed');
