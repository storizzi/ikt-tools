'use strict';
// Multi-platform UI scenarios: one scenario source tagged with several platform
// tags (@ios @android [...]) compiles to one variant per platform via
// compileScenario's `platforms`/`variants` result fields and `options.platform`
// selector. CRITICAL back-compat invariants proven here:
//   - web @ui and single-platform (@ios / @desktop) files compile byte-identically
//     to the historic emitter (`code` is always the primary variant), so all
//     consumers that read `result.code` keep working unmodified.
const ikt = require('../src');

let failures = 0;
function check(name, cond, detail) {
  if (cond) { console.log(`  ✓ ${name}`); }
  else { console.error(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); failures++; }
}

console.log('IKT multi-platform scenario test\n');

function src(tags, driver = 'ios') {
  return [
    `profile "p" {`,
    `  driver: "${driver}"`,
    `}`,
    '',
    tags,
    'scenario "Demo scenario" {',
    '  given {',
    '    use profile "p"',
    '  }',
    '  when {',
    '    browser.screenshot("shot")',
    '  }',
    '}',
  ].join('\n');
}

// 1. Plain web @ui — unchanged shape, no platform metadata
const web = ikt.compileScenario(src('@ui', 'web'), { lang: 'node' });
check('web: compiles', web.errors.length === 0, JSON.stringify(web.errors.map(e => e.message)));
check('web: type ui', web.code.includes("type: 'ui',"));
check('web: no platform field', !web.code.includes('platform:'));
check('web: platforms []', Array.isArray(web.platforms) && web.platforms.length === 0);
check('web: variants empty', web.variants && Object.keys(web.variants).length === 0);

// 2. Single-platform @ios — byte-identical primary, variants.ios === code
const ios = ikt.compileScenario(src('@ui @ios'), { lang: 'node' });
check('ios: compiles', ios.errors.length === 0);
check('ios: type integration', ios.code.includes("type: 'integration',"));
check('ios: platform ios', ios.code.includes("platform: 'ios',"));
check('ios: platforms [ios]', JSON.stringify(ios.platforms) === '["ios"]');
check('ios: variants.ios === code', ios.variants.ios === ios.code);

// 3. Multi-platform @ios @android — primary is ios, android variant differs only in platform
const multi = ikt.compileScenario(src('@ui @ios @android', 'mobile'), { lang: 'node' });
check('multi: compiles', multi.errors.length === 0);
check('multi: platforms [ios,android]', JSON.stringify(multi.platforms) === '["ios","android"]');
check('multi: primary platform ios', multi.code.includes("platform: 'ios',"));
check('multi: android variant emitted', typeof multi.variants.android === 'string' && multi.variants.android.includes("platform: 'android',"));
check('multi: android variant type integration', multi.variants.android.includes("type: 'integration',"));
check('multi: variants differ ONLY in platform line',
  multi.variants.android.replace("platform: 'android',", "platform: 'ios',") === multi.code);
check('multi: mobile driver emitted verbatim in both',
  multi.code.includes("driver: 'mobile'") && multi.variants.android.includes("driver: 'mobile'"));

// 4. options.platform selects a single variant; errors when the tag is absent
const androidOnlyVariant = ikt.compileScenario(src('@ui @ios @android', 'mobile'), { lang: 'node', platform: 'android' });
check('select: android-only output', androidOnlyVariant.errors.length === 0 && androidOnlyVariant.code.includes("platform: 'android',"));
check('select: matches the batch-emitted variant', androidOnlyVariant.code === multi.variants.android);
const badSelect = ikt.compileScenario(src('@ui @ios'), { lang: 'node', platform: 'android' });
check('select: errors when platform not tagged', badSelect.errors.length === 1 && /not tagged @android/.test(badSelect.errors[0].message));

// 5. @android alone — android is the primary
const androidOnly = ikt.compileScenario(src('@ui @android', 'android'), { lang: 'node' });
check('android-only: platform android primary', androidOnly.code.includes("platform: 'android',") && JSON.stringify(androidOnly.platforms) === '["android"]');

// 6. @desktop regression — unchanged
const desktop = ikt.compileScenario(src('@ui @desktop', 'desktop'), { lang: 'node' });
check('desktop: platform desktop', desktop.code.includes("platform: 'desktop',"));
check('desktop: variants.desktop === code', desktop.variants.desktop === desktop.code);

// 6b. @ios @android with a driver pinned to ONE of them is refused.
//
// The profile block is copied into every variant verbatim, so `driver: "ios"`
// on a scenario tagged for both platforms produced an `.android.js` that
// declared the iOS driver — the runner launched an iOS simulator for it, and
// the android variant reported success having never touched Android. Nothing
// downstream could tell, so the compiler has to.
const pinnedIos = ikt.compileScenario(src('@ui @ios @android', 'ios'), { lang: 'node' });
check('pinned driver: @ios @android + driver "ios" is a compile error',
  pinnedIos.errors.length === 1 && /pins one device/.test(pinnedIos.errors[0].message),
  JSON.stringify(pinnedIos.errors.map(e => e.message)));
check('pinned driver: nothing is emitted for it', pinnedIos.code === '' && Object.keys(pinnedIos.variants).length === 0);

const pinnedAndroid = ikt.compileScenario(src('@ui @ios @android', 'android'), { lang: 'node' });
check('pinned driver: the android pin is refused the same way',
  pinnedAndroid.errors.length === 1 && /pins one device/.test(pinnedAndroid.errors[0].message));

// The neutral driver is the documented fix, and it still compiles both variants.
const neutral = ikt.compileScenario(src('@ui @ios @android', 'mobile'), { lang: 'node' });
check('pinned driver: driver "mobile" is accepted',
  neutral.errors.length === 0 && Object.keys(neutral.variants).sort().join(',') === 'android,ios',
  JSON.stringify(neutral.errors.map(e => e.message)));

// Scoped to the mobile pair — a single-platform scenario may pin its driver.
const singlePinned = ikt.compileScenario(src('@ui @ios', 'ios'), { lang: 'node' });
check('pinned driver: a single-platform scenario may still pin its driver', singlePinned.errors.length === 0);

// 7. Canonical priority: @desktop @ios (any tag order) → ios is still primary
const reordered = ikt.compileScenario(src('@ui @desktop @ios'), { lang: 'node' });
check('priority: ios primary regardless of tag order', reordered.code.includes("platform: 'ios',") && JSON.stringify(reordered.platforms) === '["ios","desktop"]');

console.log('');
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('All multi-platform scenario checks passed');
