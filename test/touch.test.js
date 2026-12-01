'use strict';
// runtime/touch — real gestures without the host mouse.
//
// No device, simulator or browser here: a fake backend records what a gesture posts, a fake
// app answers lastTouch() from a known mapping, and a fake helper process stands in for
// idb-touch.py. What is pinned: calibration recovers each axis on its own (it once assumed the
// vertical from the horizontal and taps landed 20pt off), the drag is press → hold → nudge →
// moves → release in that order, static backends skip probing, and the idb protocol waits
// for each ack.

const { EventEmitter } = require('events');
const {
  TouchDrag, fitAxis, spreadProbePoints, adbBackend, idbBackend, remotePointerBackend,
} = require('../runtime/touch');

let failures = 0;
function check(name, cond, extra) {
  if (cond) { console.log('  ✓ ' + name); }
  else { failures++; console.log('  ✗ ' + name + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); }
}
const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

function recorder(extra = {}) {
  const log = [];
  const rec = (kind) => (bx, by) => { log.push([kind, Math.round(bx * 100) / 100, Math.round(by * 100) / 100]); };
  return { log, backend: { tap: rec('tap'), down: rec('down'), move: rec('move'), up: rec('up'), ...extra } };
}

(async () => {
  console.log('\n[fitAxis]');
  const f = fitAxis([110, 210, 310], [10, 20, 30]);
  check('recovers scale and offset', f && near(f.k, 10) && near(f.off, 10), f);
  check('no spread → null', fitAxis([5, 5], [3, 3]) === null);
  check('spread probes vary on both axes', (() => {
    const p = spreadProbePoints(0, 0, 100, 200);
    return new Set(p.map((q) => q.bx)).size > 1 && new Set(p.map((q) => q.by)).size > 1;
  })());

  console.log('\n[calibrate by probe]');
  // The app sees backend point (bx, by) at ((bx - 7) / 2, (by - 40) / 2.5): x and y differ.
  {
    const { backend, log } = recorder({ probePoints: () => spreadProbePoints(0, 0, 400, 800) });
    let seq = 0; let last = null;
    const origTap = backend.tap;
    backend.tap = (bx, by) => { origTap(bx, by); last = { x: (bx - 7) / 2, y: (by - 40) / 2.5, seq: ++seq }; };
    const probes = [];
    const td = new TouchDrag(backend);
    const map = await td.calibrate({ lastTouch: async () => last, probe: async (on) => probes.push(on) });
    check('x scale/offset', near(map.scale, 2) && near(map.offX, 7), map);
    check('y fitted on its own', near(map.scaleY, 2.5) && near(map.offY, 40), map);
    check('probe layer switched on then off', probes.join() === 'true,false', probes);
    const b = td.toBackend(100, 100);
    check('toBackend uses both axes', near(b.bx, 207) && near(b.by, 290), b);
    check('probe taps were posted', log.filter((e) => e[0] === 'tap').length >= 2);
  }
  {
    const { backend } = recorder({ probePoints: () => spreadProbePoints(0, 0, 100, 100) });
    const td = new TouchDrag(backend);
    let threw = false;
    try { await td.calibrate({ lastTouch: async () => null }); } catch (e) { threw = /probe tap/.test(e.message); }
    check('taps that never reach the app fail loudly', threw);
  }

  console.log('\n[gesture order]');
  {
    const { backend, log } = recorder({ staticMap: () => ({ scale: 1, offX: 0, offY: 0 }) });
    const td = new TouchDrag(backend);
    const m = await td.calibrate();
    check('static map skips probing', m.method === 'static');
    await td.start(10, 20, { holdMs: 1 });
    await td.move(10, 60, { steps: 4, stepMs: 0, settleMs: 0 });
    await td.end({ settleMs: 0 });
    const kinds = log.map((e) => e[0]).join(',');
    check('down, nudge, moves, up', kinds === 'down,move,move,move,move,move,up', kinds);
    check('release where the touch is', log[log.length - 1][2] === 60, log[log.length - 1]);
    let threw = false;
    try { await td.move(1, 1); } catch (e) { threw = /without start/.test(e.message); }
    check('move without a press is refused', threw);
  }
  {
    const { backend } = recorder({ staticMap: () => ({ scale: 1, offX: 0, offY: 0 }) });
    const td = new TouchDrag(backend);
    await td.calibrate();
    await td.start(0, 0, { holdMs: 1 });
    let threw = false;
    try { await td.flick(5, 5, { settleMs: 0 }); } catch (e) { threw = /burst/.test(e.message); }
    check('flick needs burst support', threw);
  }

  console.log('\n[tremor keeps a held drag alive]');
  {
    const { backend, log } = recorder({ staticMap: () => ({ scale: 1, offX: 0, offY: 0 }) });
    const td = new TouchDrag(backend, { tremorMs: 40 });
    await td.calibrate();
    await td.start(10, 20, { holdMs: 1 });
    await new Promise((r) => setTimeout(r, 200)); // the test is busy elsewhere (a slow screenshot)
    const held = log.filter((e) => e[0] === 'move');
    check('idle hold sends tremor moves', held.length >= 3, held.length);
    check('tremor stays within half a point of the touch', held.every((e) => e[1] === 10 && e[2] >= 22 && e[2] <= 22.5), held);
    await td.end({ settleMs: 0 });
    const n = log.length;
    await new Promise((r) => setTimeout(r, 150));
    check('released → no more tremor', log.length === n && log[n - 1][0] === 'up', log.slice(n - 2));
  }
  {
    // A slow backend (each event a remote round trip): a tremor queued while a move is in
    // flight must not, once its turn comes, send the touch back to where it was before.
    const slow = (kind, log) => (bx, by) => new Promise((r) => setTimeout(() => { log.push([kind, bx, by]); r(); }, 30));
    const log = [];
    const backend = { tap: slow('tap', log), down: slow('down', log), move: slow('move', log), up: slow('up', log), staticMap: () => ({ scale: 1, offX: 0, offY: 0 }) };
    const td = new TouchDrag(backend, { tremorMs: 20 });
    await td.calibrate();
    await td.start(10, 10, { holdMs: 1 });
    await new Promise((r) => setTimeout(r, 120));
    await td.move(300, 10, { steps: 1, stepMs: 0, settleMs: 150 });
    const after = log.slice(log.findIndex((e) => e[0] === 'move' && e[1] === 300));
    check('no tremor after a move goes back to the old point', after.every((e) => e[1] === 300), after);
    await td.end({ settleMs: 0 });
  }
  {
    const { backend, log } = recorder({ staticMap: () => ({ scale: 1, offX: 0, offY: 0 }) });
    check('tremorMs: 0 turns it off', await (async () => {
      const td = new TouchDrag(backend, { tremorMs: 0 });
      await td.calibrate();
      await td.start(0, 0, { holdMs: 1 });
      await new Promise((r) => setTimeout(r, 120));
      await td.end({ settleMs: 0 });
      return log.map((e) => e[0]).join() === 'down,move,up';
    })(), log);
  }

  console.log('\n[remotePointerBackend]');
  {
    const sent = [];
    const td = new TouchDrag(remotePointerBackend({ send: async (t, x, y) => { sent.push(`${t}@${x},${y}`); } }));
    await td.calibrate();
    await td.tap(3, 4);
    await td.start(1, 1, { holdMs: 1 });
    await td.flick(1, 9, { steps: 2, settleMs: 0 });
    check('tap → tap, drag → down/move…/up', sent.join(' ') === 'tap@3,4 down@1,1 move@1,3 move@1,6 move@1,9 up@1,9', sent.join(' '));
  }

  console.log('\n[adbBackend]');
  {
    const cmds = [];
    const b = adbBackend({ run: (a) => { cmds.push(a); return a === 'shell wm size' ? 'Physical size: 1080x2220' : ''; } });
    const pts = b.probePoints();
    b.down(10.4, 20.6); b.move(11, 21); b.up(11, 21);
    check('probe points inside the screen', pts.every((p) => p.bx > 0 && p.bx < 1080 && p.by > 0 && p.by < 2220));
    check('motionevent DOWN/MOVE/UP in whole pixels',
      cmds.slice(1).join('|') === 'shell input motionevent DOWN 10 21|shell input motionevent MOVE 11 21|shell input motionevent UP 11 21', cmds);
  }

  console.log('\n[idbBackend protocol]');
  {
    // A fake idb-touch.py: says ready, then acks every command line.
    const lines = [];
    const fakeSpawn = () => {
      const proc = new EventEmitter();
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.stdin = {
        write: (s) => { lines.push(s.trim()); setTimeout(() => proc.stdout.emit('data', 'ok\n'), 5); },
        end: () => {},
      };
      proc.kill = () => {};
      setTimeout(() => proc.stdout.emit('data', 'ready\n'), 5);
      return proc;
    };
    const backend = idbBackend({ udid: 'U', python: '/x/python', companion: '/x/companion', spawnFn: fakeSpawn });
    const td = new TouchDrag(backend);
    const m = await td.calibrate();
    check('waits for ready, static device-point map', m.method === 'static' && m.scale === 1);
    await td.start(100, 200, { holdMs: 1 });
    await td.end({ settleMs: 0 });
    check('each command written and acked in order (hold timed inside one press)', lines.join('|') === 'press 100.0 200.0 1|up 100.0 202.0', lines);
    lines.length = 0;
    await td.start(10, 10, { holdMs: 1 });
    await td.move(10, 40, { steps: 3, stepMs: 25, settleMs: 0 });
    await td.end({ settleMs: 0 });
    check('a whole move is ONE path command', lines.join('|') === 'press 10.0 10.0 1|path 25 10.0 21.3 10.0 30.7 10.0 40.0|up 10.0 40.0', lines);
    await td.close();
  }

  console.log('\n[idbBackend stale companion]');
  {
    // The first idb-touch cannot reach the companion and exits; the second starts.
    const fakeProc = (fail) => {
      const proc = new EventEmitter();
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.stdin = { write: () => setTimeout(() => proc.stdout.emit('data', 'ok\n'), 5), end: () => {} };
      proc.kill = () => {};
      setTimeout(() => {
        if (fail) { proc.stderr.emit('data', fail); proc.emit('exit', 1); }
        else proc.stdout.emit('data', 'ready\n');
      }, 5);
      return proc;
    };
    const STALE = "IdbException: Failed to connect to companion at address DomainSocketAddress(path='/tmp/idb/U_companion.sock')";
    let spawns = 0; const pruned = [];
    const backend = idbBackend({
      udid: 'U', python: '/x/python', companion: '/x/companion',
      spawnFn: () => fakeProc(++spawns === 1 ? STALE : null),
      pruneFn: (udid) => pruned.push(udid),
    });
    let ok = true;
    try { await backend.prepare(); await backend.tap(1, 2); } catch { ok = false; }
    check('prunes the stale companion and starts again', ok && spawns === 2 && pruned.join() === 'U', { ok, spawns, pruned });
    backend.close();

    // Still unreachable after the prune: fails, without looping.
    let spawns2 = 0;
    const backend2 = idbBackend({
      udid: 'U', python: '/x/python', companion: '/x/companion',
      spawnFn: () => { spawns2++; return fakeProc(STALE); },
      pruneFn: () => {},
    });
    let err = null;
    try { await backend2.prepare(); } catch (e) { err = e; }
    check('retries once only', err && /exited 1/.test(err.message) && spawns2 === 2, { err: err && err.message, spawns2 });

    // Another failure is not retried.
    let spawns3 = 0;
    const backend3 = idbBackend({
      udid: 'U', python: '/x/python', companion: '/x/companion',
      spawnFn: () => { spawns3++; return fakeProc('ModuleNotFoundError: idb'); },
      pruneFn: () => { throw new Error('should not prune'); },
    });
    let err3 = null;
    try { await backend3.prepare(); } catch (e) { err3 = e; }
    check('other start failures are not retried', err3 && spawns3 === 1, { err: err3 && err3.message, spawns3 });
  }

  console.log(failures ? `\n${failures} failure(s)` : '\nall touch checks passed');
  process.exit(failures ? 1 : 0);
})();
