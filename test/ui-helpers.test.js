'use strict';
// attachUiHelpers(driver, app) — tapRect / tapKey / windowSize / scrollIntoView /
// waitForKeyboard / dismissKeyboard on any driver with tapPoint + swipePoint.
//
// The fake app below scrolls like a phone list: a swipe moves the content by the
// swipe's length, and keeps moving ("fling") for a few reads afterwards. A loop that
// tapped right after its last swipe hit 22 pt below the box (a writing view in one consumer app,
// Android landscape, 2026-12-04); one that ignored the keyboard tapped under it.
const { attachUiHelpers, asRect } = require('../runtime/ui-helpers');

let failures = 0;
function check(label, cond, extra) {
  if (cond) { console.log(`  ✓ ${label}`); }
  else { console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); failures++; }
}

function fakeApp({ height = 400, width = 800, flingReads = 2 } = {}) {
  const st = { scroll: 0, fling: 0, flingLeft: 0, kb: { visible: false, height: 0, top: height }, taps: [], swipes: [], hides: 0 };
  const els = { title: { x: 10, y: 20, width: 100, height: 30 }, box: { x: 300, y: 900, width: 400, height: 44 }, top: { x: 10, y: -300, width: 100, height: 30 } };
  const app = {
    rect: (key) => {
      if (st.flingLeft > 0) { st.scroll += st.fling; st.flingLeft--; }
      const e = els[key];
      return e ? { result: { success: true, data: { ...e, y: e.y - st.scroll } } } : { result: { success: false, error: 'not on screen' } };
    },
    window: () => ({ width, height }),
    keyboard: () => st.kb,
    hideKeyboard: () => { st.hides++; st.kb = { visible: false, height: 0, top: height }; },
  };
  const driver = {
    tapPoint: async (x, y) => { st.taps.push({ x, y }); },
    swipePoint: async (x1, y1, x2, y2) => {
      st.swipes.push({ x1, y1, x2, y2 });
      st.scroll += (y1 - y2);
      st.fling = (y1 - y2) * 0.1; st.flingLeft = flingReads;
    },
  };
  return { st, app, driver };
}

(async () => {
  console.log('IKT ui-helpers test\n');

  check('asRect: a remote reply unwraps to its rect', JSON.stringify(asRect({ result: { success: true, data: { x: 1, y: 2, width: 3, height: 4 } } })) === '{"x":1,"y":2,"width":3,"height":4}');
  check('asRect: a refused reply is no rect', asRect({ result: { success: false } }) === null);

  {
    const { st, app, driver } = fakeApp();
    attachUiHelpers(driver, app);
    await driver.tapRect({ x: 10, y: 20, width: 100, height: 30 });
    check('tapRect: taps the middle', st.taps[0].x === 60 && st.taps[0].y === 35, JSON.stringify(st.taps));
    await driver.tapRect(app.rect('title'), { dy: 5 });
    check('tapRect: takes a remote reply and an offset', st.taps[1].y === 40);
    await driver.tapKey('title');
    check('tapKey: reads the rect and taps it', st.taps[2].x === 60);
    let err = '';
    try { await driver.tapKey('missing'); } catch (e) { err = e.message; }
    check('tapKey: a missing element fails naming it', err.includes('missing'), err);
    const w = await driver.windowSize();
    check('windowSize: the app window', w.width === 800 && w.height === 400);
  }

  {
    const { st, app, driver } = fakeApp();
    attachUiHelpers(driver, app);
    const r = await driver.scrollIntoView('box');
    check('scrollIntoView: swipes until the element is inside the window', r.y + 44 <= 400 - 40 && r.y >= 0, JSON.stringify(r));
    check('scrollIntoView: waited for the fling to stop (rect is current)', Math.abs(r.y - (900 - st.scroll)) < 0.01, `${r.y} vs ${900 - st.scroll}`);
    check('scrollIntoView: swipes upwards, inside the window', st.swipes.every((s) => s.y2 < s.y1 && s.y1 <= 400 && s.y2 >= 0), JSON.stringify(st.swipes));
  }

  {
    const { st, app, driver } = fakeApp();
    attachUiHelpers(driver, app);
    st.kb = { visible: true, height: 200, top: 200 };
    const r = await driver.scrollIntoView('box', { maxSwipes: 12 });
    check('scrollIntoView: keeps the element above the keyboard', r.y + 44 <= 200 - 40 + 0.01, JSON.stringify(r));
    check('scrollIntoView: never swipes on the keyboard', st.swipes.every((s) => s.y1 <= 160 && s.y2 <= 160), JSON.stringify(st.swipes));
  }

  {
    const { st, app, driver } = fakeApp();
    attachUiHelpers(driver, app);
    const r = await driver.scrollIntoView('top');
    check('scrollIntoView: scrolls down to an element above the window', r.y >= 0 && st.swipes.every((s) => s.y2 > s.y1), JSON.stringify(r));
  }

  {
    const { app, driver } = fakeApp();
    attachUiHelpers(driver, app);
    let err = '';
    try { await driver.scrollIntoView('box', { maxSwipes: 1 }); } catch (e) { err = e.message; }
    check('scrollIntoView: fails when the swipes run out, with the rect', /still outside the visible area after 1 swipes/.test(err), err);
    const soft = await driver.scrollIntoView('nothing', { soft: true });
    check('scrollIntoView: soft returns null for a missing element', soft === null);
  }

  {
    const { st, app, driver } = fakeApp();
    attachUiHelpers(driver, app);
    setTimeout(() => { st.kb = { visible: true, height: 200, top: 200 }; }, 120);
    const kb = await driver.waitForKeyboard({ timeoutMs: 2000, intervalMs: 20, settleMs: 0 });
    check('waitForKeyboard: returns once the keyboard is up', kb.visible === true);
    const was = await driver.dismissKeyboard();
    check('dismissKeyboard: hides a keyboard that is up', was === true && st.hides === 1);
    const again = await driver.dismissKeyboard();
    check('dismissKeyboard: does nothing when it is down (no Back that leaves the app)', again === false && st.hides === 1);
    let err = '';
    try { await driver.waitForKeyboard({ timeoutMs: 60, intervalMs: 20 }); } catch (e) { err = e.message; }
    check('waitForKeyboard: times out with the last state', /did not come up within 60 ms/.test(err), err);
  }

  {
    const { app, driver } = fakeApp();
    driver.tapRect = async () => 'own';
    attachUiHelpers(driver, app);
    check('a driver method of the same name is kept', (await driver.tapRect({})) === 'own');
  }

  let threw = false;
  try { attachUiHelpers({}, {}); } catch { threw = true; }
  check('attachUiHelpers: refuses an app without rect/window', threw);

  // TouchDrag.swipe: native backend swipe in backend coordinates, or down/moves/up.
  const { TouchDrag } = require('../runtime/touch');
  const calls = [];
  const td = new TouchDrag({ staticMap: () => ({ scale: 2, offX: 10, offY: 0 }), tap() {}, down: (x, y) => calls.push(['down', x, y]), move: (x, y) => calls.push(['move', x, y]), up: (x, y) => calls.push(['up', x, y]) }, { tremorMs: 0 });
  await td.calibrate();
  await td.swipe(100, 300, 100, 100, { durationMs: 20, steps: 4, settleMs: 0 });
  check('TouchDrag.swipe: down, moves and up in backend coordinates', calls[0].join() === 'down,210,600' && calls[calls.length - 1].join() === 'up,210,200' && calls.filter((c) => c[0] === 'move').length === 4, JSON.stringify(calls));
  const native = [];
  const td2 = new TouchDrag({ staticMap: () => ({ scale: 3, offX: 0, offY: 0 }), tap() {}, swipe: (...a) => native.push(a) }, { tremorMs: 0 });
  await td2.calibrate();
  await td2.swipe(10, 20, 10, 5, { durationMs: 250, settleMs: 0 });
  check('TouchDrag.swipe: uses the backend\'s native swipe when it has one', JSON.stringify(native) === '[[30,60,30,15,250]]', JSON.stringify(native));

  if (failures) { console.error(`\n${failures} failure(s)`); process.exit(1); }
  console.log('\nAll ui-helpers checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
