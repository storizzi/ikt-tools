// Which optional tools this machine has. run.js skips a kind when its tool is
// missing, and test/todo-app-features.test.js uses the same answers to decide
// whether an `if-tool:<tool>` feature had to pass or had to be skipped.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const HERE = path.join(__dirname, '..');
const on = (cmd) => !spawnSync('sh', ['-c', `command -v ${cmd}`]).status;
const quiet = (cmd, args) => { const r = spawnSync(cmd, args, { stdio: 'ignore' }); return r.status === 0; };

// Where Playwright is looked for: IKT_WEB_DRIVER_FROM, else this folder.
function playwrightModule() {
  try {
    return require(require.resolve('playwright', { paths: [process.env.IKT_WEB_DRIVER_FROM || HERE] }));
  } catch {
    return null;
  }
}

const PROBES = {
  python3: () => (on('python3') ? null : 'python3 is not on PATH'),
  pyyaml: () => (on('python3') && quiet('python3', ['-c', 'import yaml']) ? null : 'the python module yaml (PyYAML) is not installed'),
  git: () => (on('git') ? null : 'git is not on PATH'),
  bash: () => (on('bash') ? null : 'bash is not on PATH'),
  curl: () => (on('curl') ? null : 'curl is not on PATH'),
  jq: () => (on('jq') ? null : 'jq is not on PATH'),
  swift: () => {
    if (process.env.IKT_TODO_SKIP_SWIFT === '1') return 'IKT_TODO_SKIP_SWIFT=1';
    if (!on('swift')) return 'swift is not installed';
    // XCTest comes with Xcode, not with the Command Line Tools alone.
    if (process.platform === 'darwin') {
      const dev = spawnSync('xcode-select', ['-p'], { encoding: 'utf8' }).stdout.trim();
      if (!dev || /CommandLineTools/.test(dev)) return 'XCTest needs Xcode (only the Command Line Tools are selected)';
    }
    return null;
  },
  playwright: () => {
    const pw = playwrightModule();
    if (!pw) return 'Playwright is not installed (npm install playwright && npx playwright install chromium, or set IKT_WEB_DRIVER_FROM)';
    const exe = process.env.IKT_WEB_DRIVER_CHROMIUM;
    if (exe && !fs.existsSync(exe)) return `IKT_WEB_DRIVER_CHROMIUM=${exe} does not exist`;
    // The npm package without its browser download is common: launch it once to be sure.
    const r = spawnSync(process.execPath, ['-e', `
      const pw = require(${JSON.stringify(require.resolve('playwright', { paths: [process.env.IKT_WEB_DRIVER_FROM || HERE] }))});
      pw.chromium.launch(${exe ? `{ executablePath: ${JSON.stringify(exe)} }` : ''})
        .then((b) => b.close()).catch((e) => { console.error(e.message.split('\\n')[0]); process.exit(1); });
    `], { encoding: 'utf8', timeout: 30000 });
    return r.status === 0 ? null : `Playwright's browser would not start (npx playwright install chromium, or set IKT_WEB_DRIVER_CHROMIUM): ${(r.stderr || '').trim()}`;
  },
};

const cache = {};
/** null when the tool is there, otherwise why not. `tools` may be "a,b". */
function missing(tools) {
  for (const t of String(tools).split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!PROBES[t]) throw new Error(`unknown tool "${t}" (known: ${Object.keys(PROBES).join(', ')})`);
    if (!(t in cache)) cache[t] = PROBES[t]();
    if (cache[t]) return cache[t];
  }
  return null;
}

module.exports = { missing, TOOLS: Object.keys(PROBES) };
