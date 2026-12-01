'use strict';
// screen.* / device.* — text on a native device's screen (runtime/screen-text) and the
// compiler's UI-scenario verbs for it.
//
// No simulator here: fixture OCR output (an iOS 27 "Open in “Acme”?" prompt over an app
// whose own toolbar also says "Open") and a fake backend that records taps. What is pinned:
// pixels become points by the screen's scale, the alert's Open is the one nearest its title
// (never the title itself, never other "Open" text), a missing alert is harmless, and
// screen.* / device.* compile to awaited calls on the driver's screen layer — with a clear
// error on a driver without one.

const assert = require('assert');
const ikt = require('../src');
const {
  ScreenText, selectText, findAlertButton, textMatches, normaliseText, pixelsToPoints, scaleFor,
  pngSize, parseUiautomatorXml, iosSimulatorBackend, unsupportedScreen,
} = require('../runtime/screen-text');

let failures = 0;
function check(name, cond, extra) {
  if (cond) console.log('  ✓ ' + name);
  else { failures++; console.log('  ✗ ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); }
}

// What Vision read off a 1206x2622 (3x) screenshot of the prompt, in pixels. The app's
// toolbar has an "Open" button of its own near the top.
const OCR_PIXELS = [
  { text: 'Open', x: 60, y: 300, w: 120, h: 50 },
  { text: 'Board title', x: 300, y: 300, w: 300, h: 50 },
  { text: 'Open in “Acme”?', x: 375, y: 1235, w: 455, h: 62 },
  { text: 'Cancel', x: 300, y: 1395, w: 162, h: 55 },
  { text: 'Open', x: 760, y: 1395, w: 126, h: 55 },
  { text: 'Open debugger to view warnings.', x: 184, y: 2405, w: 650, h: 50 },
];

function fakeBackend(screens) {
  const taps = [];
  let i = 0;
  return {
    taps,
    backend: {
      name: 'fake',
      texts: async () => screens[Math.min(i++, screens.length - 1)],
      tap: async (x, y) => { taps.push([x, y]); },
    },
  };
}

(async () => {
  console.log('\n[matching]');
  check('curly and straight quotes are the same text', textMatches('Open in “Acme”?', 'Open in "Acme"?'));
  check('exact by default: the title is not "Open"', !textMatches('Open in “Acme”?', 'Open'));
  check('exact: false finds part of a line', textMatches('Open in “Acme”?', 'Open in', { exact: false }));
  check('ignoreCase', textMatches('SAVE', 'save', { ignoreCase: true }) && !textMatches('SAVE', 'save'));
  check('a RegExp is tested as is', textMatches('Open in “Acme”?', /^Open in .+\?$/));
  check('whitespace collapses', normaliseText('  Save   to\nFiles ') === 'Save to Files');

  console.log('\n[pixels → points]');
  check('density wins', scaleFor({ density: 3, pixelWidth: 1000, pointWidth: 100 }) === 3);
  check('else pixel width / point width', scaleFor({ pixelWidth: 1206, pointWidth: 402 }) === 3);
  check('iPad 2x', scaleFor({ pixelWidth: 1668, pointWidth: 834 }) === 2);
  check('else the fallback', scaleFor({}) === 3 && scaleFor({ fallback: 2 }) === 2);
  const pts = pixelsToPoints(OCR_PIXELS, 3);
  check('boxes divide by the scale', pts[4].x === 760 / 3 && pts[4].y === 1395 / 3 && pts[4].w === 42 && pts[4].h === 55 / 3, pts[4]);
  const png = Buffer.alloc(24);
  png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(0x49484452, 12); png.writeUInt32BE(1206, 16); png.writeUInt32BE(2622, 20);
  check('PNG size from IHDR', JSON.stringify(pngSize(png)) === JSON.stringify({ width: 1206, height: 2622 }));

  console.log('\n[selecting]');
  const first = selectText(pts, 'Open');
  check('without constraints: the first in reading order (the toolbar)', first && first.y === 100, first);
  const alertOpen = selectText(pts, 'Open', { near: 'Open in' });
  check('near the title: the alert\'s Open', alertOpen && Math.round(alertOpen.cx) === Math.round((760 + 63) / 3), alertOpen);
  check('with its centre', alertOpen && alertOpen.cy === (1395 + 27.5) / 3);
  const title = selectText(pts, 'Open in', { exact: false });
  check('near a box', selectText(pts, 'Open', { near: title }).y === alertOpen.y);
  check('the anchor itself is never the answer', selectText(pts, /^Open/, { near: title }).text === 'Open');
  check('near text not on screen → null', selectText(pts, 'Open', { near: 'Allow “X”' }) === null);
  check('maxDistance excludes far matches', selectText(pts, 'Open', { near: { x: 0, y: 0, w: 10, h: 10, text: 'corner' }, maxDistance: 20 }) === null);
  check('within a region', selectText(pts, 'Open', { within: { x: 0, y: 380, w: 402, h: 120 } }).y === alertOpen.y);
  check('index picks the n-th', selectText(pts, 'Open', { index: 1 }).y === alertOpen.y);
  assert.throws(() => selectText(pts, 'Open', { within: 'Cancel' }), /within/);
  check('within must be a box', true);

  console.log('\n[alert button]');
  const pick = findAlertButton(pts, ['Open'], { title: 'Open in' });
  check('the button nearest the title', pick && pick.button.y === alertOpen.y && pick.title.text.startsWith('Open in'), pick);
  check('no title on screen → no button (the toolbar Open is never pressed)', findAlertButton(pts.filter((b) => !b.text.startsWith('Open in')), ['Open'], { title: 'Open in' }) === null);
  check('buttons tried in order', findAlertButton(pts, ['Allow', 'Cancel'], { title: /Acme/ }).button.text === 'Cancel');

  console.log('\n[ScreenText]');
  {
    const f = fakeBackend([pts, pts.filter((b) => b.y < 380 || b.y > 700)]);
    const st = new ScreenText(f.backend, { pollMs: 1, log: () => {} });
    const r = await st.acceptSystemAlert('Open', { title: 'Open in', timeout: 50 });
    check('accept presses the alert\'s Open', r.found && r.tapped && r.button === 'Open', r);
    check('at its centre in points', f.taps.length === 1 && f.taps[0][0] === Math.round((760 + 63) / 3) && f.taps[0][1] === Math.round((1395 + 27.5) / 3), f.taps);
    check('and sees the alert gone', r.dismissed === true);
  }
  {
    const noAlert = pts.filter((b) => b.y < 380 || b.y > 700);
    const f = fakeBackend([noAlert]);
    const st = new ScreenText(f.backend, { pollMs: 1, log: () => {} });
    const t0 = Date.now();
    const r = await st.acceptSystemAlert('Open', { title: 'Open in', timeout: 30 });
    check('no alert → { found: false }, nothing tapped', r.found === false && f.taps.length === 0, r);
    check('within the short timeout', Date.now() - t0 < 1000);
  }
  {
    const f = fakeBackend([[], [], pts]);
    const st = new ScreenText(f.backend, { pollMs: 1, log: () => {} });
    const r = await st.acceptSystemAlert('Open', { title: 'Open in', timeout: 2000 });
    check('an alert that shows up late is still pressed', r.found && f.taps.length === 1);
  }
  {
    const f = fakeBackend([pts]);
    const st = new ScreenText(f.backend, { pollMs: 1, log: () => {} });
    const r = await st.dismissSystemAlert(undefined, { title: 'Open in', timeout: 10 });
    check('dismiss defaults to Cancel', r.button === 'Cancel', r);
  }
  {
    const f = fakeBackend([pts]);
    const st = new ScreenText(f.backend, { pollMs: 1, log: () => {} });
    check('findText: one look, null when absent', (await st.findText('Save to Files')) === null);
    check('findText: the box when present', (await st.findText('Cancel')).text === 'Cancel');
    const tapped = await st.tapText('Cancel', { timeout: 10 });
    check('tapText taps the centre', tapped.found && f.taps.length === 1 && tapped.at.x === Math.round((300 + 81) / 3));
    let err = null;
    try { await st.tapText('Save', { timeout: 5 }); } catch (e) { err = e; }
    check('tapText throws on a miss, naming what was on screen', err && /Save/.test(err.message) && /Cancel/.test(err.message), err && err.message);
    const opt = await st.tapText('Save', { timeout: 5, optional: true });
    check('optional: { found: false, seen }', opt.found === false && opt.seen.includes('Cancel'));
    err = null;
    try { await st.waitForText('Save', { timeout: 5 }); } catch (e) { err = e; }
    check('waitForText throws on a miss', !!err);
  }
  {
    // The iOS backend: a fake screenshot + fake OCR in pixels → points by the scale given.
    const be = iosSimulatorBackend({ udid: 'X', scale: 3, screenshot: () => {}, ocr: () => OCR_PIXELS, tap: () => {} });
    const t = await be.texts();
    check('iOS backend returns points', t[4].x === 760 / 3 && t.length === OCR_PIXELS.length);
  }
  {
    const u = unsupportedScreen('web');
    let err = null;
    try { await u.tapText('x'); } catch (e) { err = e; }
    check('unsupported driver names verb and platform', err && /screen\.tapText is not supported on the web driver/.test(err.message));
  }

  console.log('\n[uiautomator]');
  const xml = '<?xml version="1.0"?><hierarchy><node text="" content-desc="" bounds="[0,0][1080,2400]">' +
    '<node text="Open with Acme?" bounds="[100,900][980,980]" />' +
    '<node text="Just once" content-desc="Just once" bounds="[600,1100][900,1200]" />' +
    '<node text="Tom &amp; Jerry&#39;s" bounds="[10,10][200,60]" /><node text="Bad" bounds="[5,5][5,9]" /></hierarchy>';
  const lines = parseUiautomatorXml(xml);
  check('nodes with text, in pixels', lines.length === 3 && lines[0].text === 'Open with Acme?' && lines[0].w === 880, lines);
  check('text and content-desc the same → once', lines.filter((l) => l.text === 'Just once').length === 1);
  check('entities decoded', lines[2].text === "Tom & Jerry's");

  console.log('\n[compiler: screen.* / device.* in UI scenarios]');
  const source = [
    'profile "p" {', '  driver: "mobile"', '}', '',
    '@ui @ios @android',
    'scenario "Deep link" {',
    '  given {', '    use profile "p"', '  }',
    '  when {',
    '    alert = device.acceptSystemAlert("Open", { title: "Open in", timeout: 3000 })',
    '    box = screen.findText("Save to Files", { near: "PDF Document" })',
    '    screen.tapText("Save", { within: box, timeout: 2000 })',
    '    screen.waitForText(/Saved/)',
    '    if screen.findText("Keep Both") { screen.tapText("Keep Both") }',
    '    all = screen.texts()',
    '  }',
    '  then {', '    assert.ok(alert.found || !alert.found)', '  }',
    '}',
  ].join('\n');
  const r = ikt.compileScenario(source);
  const code = r.code;
  check('device.* → awaited driver call', code.includes("alert = await _iktScreen(browser, 'device.acceptSystemAlert').acceptSystemAlert('Open', { title: 'Open in', timeout: 3000 });"), code.split('\n').filter((l) => l.includes('acceptSystemAlert'))[0]);
  check('screen.findText awaited', code.includes("box = await _iktScreen(browser, 'screen.findText').findText('Save to Files', { near: 'PDF Document' });"));
  check('bare statement awaited', code.includes("await _iktScreen(browser, 'screen.tapText').tapText('Save', { within: box, timeout: 2000 });"));
  check('regex argument kept', /await _iktScreen\(browser, 'screen\.waitForText'\)\.waitForText\(\/Saved\/\)/.test(code));
  check('awaited inside a condition', code.includes("if ((await _iktScreen(browser, 'screen.findText').findText('Keep Both')))") || code.includes("if (await _iktScreen(browser, 'screen.findText').findText('Keep Both'))"), code.split('\n').filter((l) => l.includes('Keep Both'))[0]);
  check('helper emitted once', (code.match(/function _iktScreen\(/g) || []).length === 1);
  check('every platform variant has it', Object.values(r.variants || { x: code }).every((c) => c.includes('function _iktScreen(')));
  check('the generated module parses', (() => { try { new Function('require', 'module', code); return true; } catch (e) { console.log(e.message); return false; } })());

  // The helper at run time: a driver with a screen, and one without.
  const m = { exports: {} };
  new Function('require', 'module', code)(require, m);
  const calls = [];
  const layer = {
    acceptSystemAlert: async (...a) => { calls.push(['accept', ...a]); return { found: true }; },
    findText: async (t) => { calls.push(['find', t]); return t === 'Keep Both' ? null : { x: 1, y: 2, w: 3, h: 4 }; },
    tapText: async (...a) => { calls.push(['tap', ...a]); return { found: true }; },
    waitForText: async (t) => { calls.push(['wait', String(t)]); return {}; },
    texts: async () => [],
  };
  await m.exports.run({ browser: { screen: layer, applyProfile: async () => {} }, remote: {}, http: {}, output: { addLog() {} }, config: {} });
  check('verbs reach browser.screen in order', calls.map((c) => c[0]).join(',') === 'accept,find,tap,wait,find', calls);
  check('device.* falls back to browser.screen', calls[0][1] === 'Open');
  let err = null;
  try { await m.exports.run({ browser: { platform: "web", applyProfile: async () => {} }, remote: {}, http: {}, output: { addLog() {} }, config: {} }); } catch (e) { err = e; }
  check('a driver without a screen: clear error', err && /device\.acceptSystemAlert is not supported on the web driver/.test(err.message), err && err.message);

  const plain = ikt.compileScenario(source.replace(/^.*(screen|device)\..*$/gm, '    x = 1').replace('alert.found || !alert.found', 'true')).code;
  check('no helper when unused', !plain.includes('_iktScreen'));

  // Outside UI scenarios `device` is an ordinary name (API suites read login devices).
  const api = ikt.compile('suite "S" {\n  test "t" {\n    device = mongo.getLoginDevice("x")\n    assert.equal(device.status, "active")\n  }\n}\n', { languages: ['node'] });
  const apiCode = (api.node || api.outputs?.node || JSON.stringify(api));
  check('API suite: device stays a variable', !String(apiCode).includes('_iktScreen'));

  // The same rule for every async call used as an if condition in a UI scenario.
  const offline = ikt.compileScenario(source.replace('    all = screen.texts()', '    if browser.isOffline() { x = 1 }')).code;
  check('if browser.x() is awaited', offline.includes('if ((await browser.isOffline()))') || offline.includes('if (await browser.isOffline())'), offline.split('\n').filter((l) => l.includes('isOffline'))[0]);

  console.log(failures ? `\n${failures} failed` : '\nall passed');
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
