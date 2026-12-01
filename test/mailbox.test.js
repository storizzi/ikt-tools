'use strict';
// The capture mailbox, exercised over a real socket rather than by calling the
// parser directly — the protocol handling is most of what can break.
const assert = require('assert');
const net = require('net');
const { createMailbox, decodeBody, decodeHeader } = require('../runtime/mailbox');

let failures = 0;
const check = (label, cond, extra) => {
  if (cond) { console.log(`  ✓ ${label}`); return; }
  failures++; console.log(`  ✗ ${label}${extra ? `\n      ${extra}` : ''}`);
};

/**
 * Speak just enough SMTP to deliver one message.
 *
 * Acts once per complete REPLY (its final line: three digits then a space), never once per
 * data chunk. TCP promises neither: one reply can arrive split (EHLO's `250-…` then
 * `250 …`) and two can arrive in one chunk. Counting chunks put the client out of step on a
 * loaded machine, and it then waited forever for a reply that had already come.
 */
function send(port, { from, to, data }) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(port, '127.0.0.1');
    const script = [`EHLO test`, `MAIL FROM:<${from}>`, `RCPT TO:<${to}>`, `DATA`];
    let step = -1;
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('error', reject);
    sock.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (line[3] === '-') continue;   // not the last line of a multi-line reply
        if (line.startsWith('354')) { sock.write(data.replace(/\r?\n/g, '\r\n') + '\r\n.\r\n'); continue; }
        if (line.startsWith('250 2.0.0 Ok: queued')) { sock.write('QUIT\r\n'); continue; }
        if (line.startsWith('221')) { sock.end(); resolve(); return; }
        step++;
        if (step < script.length) sock.write(script[step] + '\r\n');
      }
    });
  });
}

(async () => {
  const mb = await createMailbox({ port: 0 });
  check('binds an ephemeral port on loopback', mb.port > 0 && mb.host === '127.0.0.1');

  // ⚠️ The URL is deliberately long enough that quoted-printable wraps it, with
  // the soft break landing INSIDE the token — the exact shape that silently
  // yields a broken confirmation link.
  const token = 'b2fe9b512b1cd5fdcd811629759bb85298d2d76de824eb9ae899f1c4e44cdc9d';
  const url = `https://example.test/account/confirm-deletion?token=${token}`;
  // ⚠️ VALID quoted-printable, as a real mailer emits: a literal '=' in the URL
  // is encoded '=3D', and the line is wrapped with a trailing '=' soft break landing
  // INSIDE the token. A fixture with a raw '=' is not QP at all, and testing against
  // it would have "proved" a decoder that mishandles real mail.
  const qpUrl = url.replace(/=/g, '=3D');
  const qp = qpUrl.slice(0, 60) + '=\n' + qpUrl.slice(60);
  await send(mb.port, {
    from: 'noreply@example.test', to: 'someone@example.test',
    data: [
      'Subject: =?UTF-8?Q?Confirm_your_d=C3=A9letion?=',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Click to confirm:',
      qp,
      'Thanks.',
    ].join('\n'),
  });

  const msg = await mb.waitFor({ to: 'someone@example.test' }, { timeoutMs: 5000 });
  check('captures a delivered message', !!msg);
  check('decodes an RFC 2047 subject', msg.subject === 'Confirm your déletion', JSON.stringify(msg.subject));
  check('rejoins a quoted-printable soft break inside a URL',
    msg.body.includes(url), 'the URL came back broken — link extraction would fail on exactly the links that matter');

  const link = mb.linkIn(msg, /confirm-deletion/);
  check('extracts the confirmation link whole', link === url, JSON.stringify(link));
  check('…and the token survives intact', !!link && link.endsWith(token));

  // Selection + the already-arrived case.
  check('waitFor matches on subject', (await mb.waitFor({ subject: 'Confirm' }, { timeoutMs: 2000 })).body.length > 0);
  check('waitFor returns a message that arrived BEFORE the wait began', !!(await mb.waitFor({ contains: 'Thanks.' }, { timeoutMs: 2000 })));

  // A miss must fail loudly, and say what it did see.
  let err = null;
  try { await mb.waitFor({ subject: 'Nothing like this' }, { timeoutMs: 300 }); } catch (e) { err = e; }
  check('a miss throws rather than hanging or returning undefined', !!err);
  check('…and the message names what WAS captured', !!err && /Captured so far/.test(err.message));

  mb.reset();
  check('reset clears the captured set', mb.all().length === 0);

  // Trailing punctuation is the other way a link silently 404s.
  check('strips trailing punctuation from a URL',
    ({ body: 'go to https://example.test/x?t=1.' }, mb.linkIn({ body: 'go to https://example.test/x?t=1.' }) === 'https://example.test/x?t=1'));

  check('base64 bodies decode', decodeBody(Buffer.from('hello link').toString('base64'), 'base64') === 'hello link');
  check('a plain body is passed through untouched', decodeBody('plain', undefined) === 'plain');
  check('decodeHeader leaves a plain subject alone', decodeHeader('Just text') === 'Just text');

  await mb.close();
  console.log(failures ? `\n${failures} failure(s)` : '\nmailbox: all pass');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('runner error:', e.stack || e.message); process.exit(1); });
