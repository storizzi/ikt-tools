'use strict';
// The web-driver contract, driven for real: every engine that is installed runs the same checks
// against one fixture page, so a verb that behaves differently on Playwright and Puppeteer fails
// here instead of in a consumer's suite.
//
// ⚠️ NEITHER LIBRARY IS A DEPENDENCY OF IKT (see web-driver.test.js), so this finds them where a
// consumer installed them: IKT_WEB_DRIVER_FROM=<a directory whose node_modules has playwright
// and/or puppeteer(-core)>. IKT_WEB_DRIVER_CHROMIUM=<binary> launches that Chromium instead
// (puppeteer-core has none of its own). An engine that is not there is reported as UNCHECKED,
// never as a pass; with no IKT_WEB_DRIVER_FROM at all, nothing launches and the file says so.
//
//   IKT_WEB_DRIVER_FROM=~/app/tools/ikt node test/web-driver-live.test.js
//
// Written for the verbs one consumer's page objects needed to leave nativePage() (2026-11): role
// queries, the pointer, the window, focus/type/select, waiting for something to go.

const http = require('http');
const { createDriver, DRIVER_NAMES, MISSING } = require('../runtime/web-driver');

const FROM = process.env.IKT_WEB_DRIVER_FROM;
const CHROMIUM = process.env.IKT_WEB_DRIVER_CHROMIUM || undefined;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>driver fixture</title></head>
<body style="margin:0;font:14px sans-serif">
<button aria-label="Close tag set view">x</button>
<button>Open Alpha (3)</button><button>Reopen Alpha</button>
<button style="display:none">Settings</button><button id="settings">Settings</button>
<button id="temp">Temporary</button>
<div role="menu" aria-label="Tab actions">
  <button role="menuitem">Pin</button><button role="menuitem">Unpin All</button>
  <button role="menuitemradio" aria-checked="true">Wrap tabs onto extra lines</button>
  <button aria-expanded="false">Bulk Actions</button>
</div>
<div id="other"></div>
<label><input type="checkbox" id="cb"> operator</label>
<select id="sel"><option value="a">A</option><option value="b">B</option></select>
<input id="field">
<div id="scroller" style="height:60px;width:200px;overflow:auto"><div style="height:600px">rows</div></div>
<p>Acme Documentation</p><p>Documentation</p>
<div id="gone">temporary</div>
<div id="target" style="position:absolute;left:300px;top:300px;width:50px;height:50px;background:#ccc"></div>
<script>
  window.__log = [];
  document.addEventListener('click', (e) => {
    const t = e.target.closest('button,p,[id]');
    window.__log.push(t ? (t.id === 'target' ? 'target@' + e.clientX + ',' + e.clientY : t.textContent.trim()) : '?');
  });
  document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && !['Control', 'Meta'].includes(e.key)) window.__log.push('key:' + (e.ctrlKey ? 'Control+' : '') + (e.metaKey ? 'Meta+' : '') + e.key.toUpperCase()); });
  document.getElementById('sel').addEventListener('change', (e) => window.__log.push('change:' + e.target.value));
  setTimeout(() => document.getElementById('temp').remove(), 300);
  setTimeout(() => document.getElementById('gone').remove(), 300);
  window.__overlay = () => {
    const o = document.createElement('div');
    o.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:9';
    const b = document.createElement('button');
    b.textContent = 'Keep Old Data';
    b.onclick = (e) => { e.stopPropagation(); window.__log.push('Keep Old Data'); o.remove(); };
    o.appendChild(b);
    document.body.appendChild(o);
  };
</script></body></html>`;

let failures = 0;
let checkedEngines = 0;
function check(name, cond, extra) {
  if (cond) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); }
}
async function attempt(name, fn) {
  try { await fn(); } catch (e) { check(name, false, e.message.split('\n')[0]); }
}

async function run(name, baseUrl) {
  const made = createDriver({ driver: name, baseUrl, resolveFrom: FROM, executablePath: CHROMIUM, viewport: { width: 800, height: 600 }, timeout: 5000, permissions: ['clipboard-read', 'clipboard-write'] });
  console.log(`\n[${name}]`);
  if (made.driver === MISSING) { console.log(`  · UNCHECKED: ${name} is not installed under ${FROM}`); return; }
  const d = made.driver;
  try {
    await d.launch();
  } catch (e) {
    console.log(`  · UNCHECKED: ${name} could not launch (${e.message.split('\n')[0]})`);
    return;
  }
  checkedEngines++;
  const log = () => d.evalInPage('window.__log.splice(0)');
  try {
    await d.navigateTo('/', { waitUntil: 'load' });
    await log();

    await attempt('clickRole skips the hidden twin and clicks the visible control', async () => {
      await d.clickRole('button', 'Settings');
      check('clickRole skips the hidden twin and clicks the visible control', (await log()).join() === 'Settings');
    });
    await attempt('a RegExp name', async () => {
      await d.clickRole('button', /^Open Alpha/);
      check('a RegExp name matches only where it says (not "Reopen Alpha")', (await log()).join() === 'Open Alpha (3)');
    });
    await attempt('exact: false', async () => {
      await d.clickRole('button', 'reopen', { exact: false });
      check('exact: false is a case-blind "contains"', (await log()).join() === 'Reopen Alpha');
    });
    await attempt('exact by default', async () => {
      check('a string name is exact by default', !(await d.isRoleVisible('button', 'Open Alpha')));
    });
    check('within confines the search to its first match',
      (await d.isRoleVisible('menuitem', 'Unpin All', { within: '[role="menu"][aria-label="Tab actions"]' }))
      && !(await d.isRoleVisible('menuitem', 'Unpin All', { within: '#other' })));
    check('within a selector that matches nothing finds nothing', !(await d.isRoleVisible('menuitem', 'Pin', { within: '#absent' })));
    check('aria-label is the accessible name', await d.isRoleVisible('button', 'Close tag set view'));

    await attempt('roleState', async () => {
      const radio = await d.roleState('menuitemradio', /Wrap tabs/);
      check('roleState reads aria-checked', radio && radio.checked === true, radio);
      const section = await d.roleState('button', 'Bulk Actions');
      check('roleState reads aria-expanded', section && section.expanded === false, section);
      check('roleState is null when nothing matches', (await d.roleState('button', 'Nope')) === null);
      await d.clickRole('checkbox', 'operator');
      const cb = await d.roleState('checkbox', 'operator');
      check('roleState reads a native checkbox from the element (a label names it)', cb && cb.checked === true, cb);
    });

    await attempt('waitForRole gone', async () => {
      await d.waitForRole('button', 'Temporary', { state: 'gone', timeout: 3000 });
      check('waitForRole state "gone" waits for the control to go', !(await d.isRoleVisible('button', 'Temporary')));
    });
    await attempt('waitForRole visible', async () => {
      await d.waitForRole('menuitem', 'Pin');
      check('waitForRole resolves for a visible control', true);
    });
    let threw = false;
    try { await d.waitForRole('button', 'Never There', { timeout: 400 }); } catch { threw = true; }
    check('waitForRole throws on timeout', threw);

    await attempt('waitForGone', async () => {
      await d.waitForGone('#gone', { timeout: 3000 });
      await d.waitForGone('#never-existed', { timeout: 1000 });
      check('waitForGone resolves once it is gone, and at once for what never was', true);
    });

    await attempt('focus + typeText', async () => {
      await d.focus('#field');
      await d.typeText('hi there');
      check('focus + typeText type into the field', (await d.evalInPage('document.getElementById("field").value')) === 'hi there');
    });
    await attempt('pressKey chord', async () => {
      await d.focus('#field');
      await log();
      await d.pressKey('Control+U');
      await d.pressKey('x');
      const seen = await log();
      check('pressKey holds a chord\'s modifiers ("Control+U"), then releases them', seen.join() === 'key:Control+U', seen);
    });
    await attempt('selectOption', async () => {
      await log();
      await d.selectOption('#sel', 'b');
      check('selectOption sets the value and fires change',
        (await d.evalInPage('document.getElementById("sel").value')) === 'b' && (await log()).includes('change:b'));
    });

    await attempt('boundingBox', async () => {
      const box = await d.boundingBox('#target');
      check('boundingBox is in viewport pixels', box && Math.round(box.x) === 300 && Math.round(box.y) === 300 && Math.round(box.width) === 50, box);
      check('boundingBox is null for no match', (await d.boundingBox('#absent')) === null);
    });
    await attempt('roleBox', async () => {
      const box = await d.roleBox('button', 'Close tag set view');
      const want = await d.boundingBox('button[aria-label="Close tag set view"]');
      check('roleBox is where the control is', box && want && Math.round(box.x) === Math.round(want.x) && Math.round(box.width) === Math.round(want.width), { box, want });
      check('roleBox is null for no match', (await d.roleBox('button', 'Nope')) === null);
    });
    await attempt('clickAt', async () => {
      await log();
      await d.clickAt(325, 325);
      check('clickAt clicks what is at the point', (await log()).join() === 'target@325,325');
    });
    await attempt('wheelAt', async () => {
      const box = await d.boundingBox('#scroller');
      await d.wheelAt(box.x + 50, box.y + 30, 0, 120);
      await new Promise((r) => setTimeout(r, 300));
      check('wheelAt scrolls what is under the pointer', (await d.evalInPage('document.getElementById("scroller").scrollTop')) > 0);
    });

    await attempt('exact text', async () => {
      check('isTextVisible exact', await d.isTextVisible('Documentation', { exact: true }));
      await log();
      await d.clickText('Documentation', { exact: true });
      check('clickText exact skips the longer text that contains it', (await log()).join() === 'Documentation');
    });

    await attempt('viewport', async () => {
      const v = await d.getViewport();
      check('getViewport reports the launch size', v.width === 800 && v.height === 600, v);
      await d.setViewport({ width: 640, height: 500 });
      check('setViewport resizes the window the page sees',
        (await d.evalInPage('window.innerWidth')) === 640 && (await d.getViewport()).width === 640);
    });

    await attempt('autoDismiss', async () => {
      await d.autoDismiss('button', 'Keep Old Data');
      await d.evalInPage('window.__overlay()');
      await log();
      await new Promise((r) => setTimeout(r, 400));
      await d.clickRole('button', 'Settings');
      const seen = await log();
      check('autoDismiss clears a prompt that covers the page, so the next click lands', seen.join() === 'Keep Old Data,Settings', seen);
    });

    await attempt('bringToFront', async () => { await d.bringToFront(); check('bringToFront', true); });
    await attempt('clipboard permissions', async () => {
      await d.bringToFront();
      await d.setClipboard('ikt clipboard');
      check('the clipboard permissions launch option lets the page write and read the clipboard',
        (await d.evalInPage('navigator.clipboard.readText()')) === 'ikt clipboard');
      await d.evalInPage('document.getElementById("field").value = ""');
      await d.paste('#field');
      check('paste puts the clipboard into the field the way a person does',
        (await d.evalInPage('document.getElementById("field").value')) === 'ikt clipboard');
      await d.evalInPage('document.getElementById("field").value = ""');
      await d.focus('#field');
      await d.pressKey(process.platform === 'darwin' ? 'Meta+V' : 'Control+V');
      check('the platform paste chord pastes too', (await d.evalInPage('document.getElementById("field").value')) === 'ikt clipboard');
    });
  } finally {
    await d.close();
  }
}

(async () => {
  if (!FROM) {
    console.log('web-driver live: UNCHECKED — set IKT_WEB_DRIVER_FROM to a directory with playwright and/or puppeteer installed.');
    return;
  }
  const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(PAGE); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const name of DRIVER_NAMES) await run(name, baseUrl);
  } finally {
    server.close();
  }
  if (failures) { console.log(`\nFAILED: ${failures} check(s).`); process.exit(1); }
  console.log(checkedEngines ? `\nPASSED on ${checkedEngines} engine(s).` : '\nUNCHECKED: no engine could run.');
})().catch((e) => { console.error(e); process.exit(1); });
