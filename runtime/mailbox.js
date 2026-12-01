'use strict';
/**
 * A capture-only SMTP server, for tests that must read what the app emailed.
 *
 * ── Why this exists ─────────────────────────────────────────────────────────
 *
 * Every double opt-in flow — account deletion, password reset, invites — hands
 * the user a token by EMAIL and stores only its hash. So the confirm step is
 * untestable from the API alone: there is no endpoint that will hand back the
 * token, by design. Without a mailbox a suite can prove that requesting does not
 * yet act, and nothing after that. The whole point of a double opt-in is the
 * second step.
 *
 * ── Why no dependencies ─────────────────────────────────────────────────────
 *
 * IKT has zero runtime dependencies and that is worth more than the ~120 lines
 * saved by `smtp-server` + `mailparser`: every consumer installs this framework,
 * and a test harness that drags a dependency tree into four repos is one that
 * gets pinned, then forked, then abandoned. SMTP is a line protocol and we only
 * ever need the receiving half of it.
 *
 * ── What it is NOT ──────────────────────────────────────────────────────────
 *
 * It proves the app SENT something, never that anything arrives. Deliverability
 * — SPF, DKIM, reputation, bounces — is a production concern and no local fake
 * can speak to it. Treating a green mailbox test as evidence that mail works
 * would be worse than having no test.
 *
 * ⚠️ LOOPBACK ONLY. It binds 127.0.0.1 and refuses any other host: a fake that
 * could be pointed at a real interface is one that can accept real mail, and a
 * test fixture holding real customer mail is the worst outcome available here.
 */

const net = require('net');

const DEFAULT_PORT = 2525;

/** Decode the transfer encodings nodemailer actually emits for a text part. */
function decodeBody(body, encoding) {
  const enc = String(encoding || '').toLowerCase();
  if (enc === 'base64') {
    try { return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8'); }
    catch { return body; }
  }
  if (enc === 'quoted-printable') {
    // ⚠️ SOFT LINE BREAKS FIRST. quoted-printable wraps at 76 chars with a
    // trailing `=`, and a long confirmation URL is exactly what gets wrapped —
    // so decoding =XX without first rejoining the line yields a URL with a hole
    // in the middle, and link extraction fails on precisely the links that
    // matter most. This is the bug this function exists to not have.
    // Normalise line endings FIRST. A soft break arrives as `=\r\n`, but a
    // transport that has re-wrapped can deliver `=\r\r\n`, and a regex that
    // insists on exactly one CR leaves the `=` in place — which the hex pass then
    // reads as an escape, corrupting the very token the break was splitting.
    // Measured: a wrapped URL came back as `…token²fe9b51=`.
    const joined = body.replace(/\r/g, '').replace(/=\n/g, '');
    // Decode to BYTES, then interpret as UTF-8. Decoding each =XX straight to a
    // JS char yields Latin-1 — `=C3=A9` became "Ã©" rather than "é".
    const bytes = [];
    for (let i = 0; i < joined.length; i++) {
      if (joined[i] === '=' && /[0-9A-Fa-f]{2}/.test(joined.slice(i + 1, i + 3))) {
        bytes.push(parseInt(joined.slice(i + 1, i + 3), 16)); i += 2;
      } else {
        for (const b of Buffer.from(joined[i], 'utf8')) bytes.push(b);
      }
    }
    return Buffer.from(bytes).toString('utf8');
  }
  return body;
}

/** RFC 2047 encoded-word, which is how a non-ASCII Subject arrives. */
function decodeHeader(value) {
  return String(value || '').replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_, charset, kind, text) => {
    try {
      if (kind.toUpperCase() === 'B') return Buffer.from(text, 'base64').toString('utf8');
      // Bytes, then UTF-8 — see decodeBody. `=?UTF-8?Q?d=C3=A9letion?=` decoded
      // per-char gives "dÃ©letion", which is the classic mojibake and would have
      // shipped as the behaviour of a subject matcher.
      const src = text.replace(/_/g, ' ');
      const out = [];
      for (let i = 0; i < src.length; i++) {
        if (src[i] === '=' && /[0-9A-Fa-f]{2}/.test(src.slice(i + 1, i + 3))) {
          out.push(parseInt(src.slice(i + 1, i + 3), 16)); i += 2;
        } else {
          for (const b of Buffer.from(src[i], 'utf8')) out.push(b);
        }
      }
      return Buffer.from(out).toString('utf8');
    } catch { return text; }
  });
}

/** Minimal parse: the headers a test selects on, and a decoded body to search. */
function parseMessage(raw, envelope) {
  const split = raw.indexOf('\r\n\r\n') >= 0 ? raw.indexOf('\r\n\r\n') : raw.indexOf('\n\n');
  const headerBlock = split >= 0 ? raw.slice(0, split) : raw;
  let body = split >= 0 ? raw.slice(split).replace(/^(\r?\n){2}/, '') : '';

  const headers = {};
  // Unfold continuation lines before splitting, or a wrapped Subject loses its tail.
  for (const line of headerBlock.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }

  // Multipart: decode every part and concatenate. Crude on purpose — a test
  // looks for a link or a phrase, and which MIME part carried it is not the
  // subject of the test.
  const ctype = headers['content-type'] || '';
  const boundary = (ctype.match(/boundary="?([^";]+)"?/i) || [])[1];
  if (boundary) {
    const parts = body.split(new RegExp(`--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    body = parts.map((part) => {
      const ps = part.indexOf('\r\n\r\n') >= 0 ? part.indexOf('\r\n\r\n') : part.indexOf('\n\n');
      if (ps < 0) return '';
      const ph = {};
      for (const l of part.slice(0, ps).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
        const i = l.indexOf(':');
        if (i > 0) ph[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
      }
      return decodeBody(part.slice(ps).replace(/^(\r?\n){2}/, ''), ph['content-transfer-encoding']);
    }).join('\n');
  } else {
    body = decodeBody(body, headers['content-transfer-encoding']);
  }

  return {
    to: envelope.to.join(', '),
    from: envelope.from,
    subject: decodeHeader(headers.subject),
    headers,
    body,
    raw,
    receivedAt: new Date().toISOString(),
  };
}

/**
 * Start the capture server.
 * @param {object} [opts]
 * @param {number} [opts.port] 0 for an ephemeral port; default 2525 so an app
 *   started separately can be pointed at a known SMTP_PORT.
 */
async function createMailbox(opts = {}) {
  const port = opts.port === undefined ? DEFAULT_PORT : opts.port;
  const messages = [];

  const server = net.createServer((socket) => {
    let buf = '';
    let inData = false;
    let dataLines = [];
    let envelope = { from: null, to: [] };
    const say = (s) => socket.write(s + '\r\n');

    say('220 ikt-mailbox ESMTP capture-only');
    socket.setEncoding('utf8');
    socket.on('error', () => { /* a client hanging up mid-session is not a test failure */ });
    socket.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0 || (!inData && (i = buf.indexOf('\n')) >= 0)) {
        const line = buf.slice(0, i);
        buf = buf.slice(buf.startsWith(line + '\r\n') ? i + 2 : i + 1);

        if (inData) {
          if (line === '.') {
            inData = false;
            messages.push(parseMessage(dataLines.join('\r\n'), envelope));
            dataLines = [];
            envelope = { from: null, to: [] };
            say('250 2.0.0 Ok: queued');
          } else {
            // Undo dot-stuffing (RFC 5321 §4.5.2).
            dataLines.push(line.startsWith('..') ? line.slice(1) : line);
          }
          continue;
        }

        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO') { say('250-ikt-mailbox'); say('250 8BITMIME'); }
        else if (cmd === 'HELO') say('250 ikt-mailbox');
        else if (cmd === 'MAIL') { envelope.from = (line.match(/<([^>]*)>/) || [])[1] || null; say('250 2.1.0 Ok'); }
        else if (cmd === 'RCPT') { const a = (line.match(/<([^>]*)>/) || [])[1]; if (a) envelope.to.push(a); say('250 2.1.5 Ok'); }
        else if (cmd === 'DATA') { inData = true; say('354 End data with <CR><LF>.<CR><LF>'); }
        else if (cmd === 'RSET') { envelope = { from: null, to: [] }; say('250 2.0.0 Ok'); }
        else if (cmd === 'QUIT') { say('221 2.0.0 Bye'); socket.end(); }
        else say('250 2.0.0 Ok');
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    // ⚠️ 127.0.0.1, never 0.0.0.0 — see the header.
    server.listen(port, '127.0.0.1', resolve);
  });

  const actualPort = server.address().port;

  return {
    port: actualPort,
    host: '127.0.0.1',
    messages,

    /** Everything captured, newest last. */
    all: () => messages.slice(),

    /** Forget what has been captured — call between tests that both send. */
    reset: () => { messages.length = 0; },

    /**
     * Wait for a message matching `where`, and RETURN it.
     *
     * ⚠️ Matches against messages already captured too. Mail commonly arrives
     * before the HTTP response that triggered it returns, so a wait that only
     * watched for NEW messages would hang on exactly the fast path.
     *
     * @param {object} where {to, subject, contains} — substrings, all optional
     * @param {object} [o] {timeoutMs = 15000, pollMs = 100}
     */
    async waitFor(where = {}, o = {}) {
      const timeoutMs = o.timeoutMs === undefined ? 15000 : o.timeoutMs;
      const pollMs = o.pollMs || 100;
      const hit = (m) =>
        (!where.to || String(m.to).includes(where.to)) &&
        (!where.subject || String(m.subject).includes(where.subject)) &&
        (!where.contains || String(m.body).includes(where.contains));

      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const found = messages.filter(hit);
        if (found.length) return found[found.length - 1];
        if (Date.now() >= deadline) {
          const seen = messages.map((m) => `${m.to} | ${m.subject}`).join('\n    ') || '(nothing captured)';
          throw new Error(
            `mailbox.waitFor timed out after ${timeoutMs}ms looking for ${JSON.stringify(where)}.\n` +
            `  Captured so far:\n    ${seen}\n` +
            `  If nothing was captured, the app is probably not pointed at this mailbox ` +
            `(SMTP_HOST=127.0.0.1 SMTP_PORT=${actualPort}).`
          );
        }
        await new Promise((r) => setTimeout(r, pollMs));
      }
    },

    /**
     * First URL in `msg` matching `pattern`.
     * ⚠️ Trailing `.`/`,`/`)`/quote are stripped: a URL at the end of a sentence
     * otherwise carries the punctuation into the token and the link 404s.
     */
    linkIn(msg, pattern) {
      const urls = String(msg && msg.body || '').match(/https?:\/\/[^\s"'<>\]]+/g) || [];
      const cleaned = urls.map((u) => u.replace(/[.,;:)\]}>'"]+$/, ''));
      if (!pattern) return cleaned[0] || null;
      const re = pattern instanceof RegExp ? pattern : new RegExp(String(pattern));
      return cleaned.find((u) => re.test(u)) || null;
    },

    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { createMailbox, DEFAULT_PORT, parseMessage, decodeBody, decodeHeader };
