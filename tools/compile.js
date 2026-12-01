'use strict';
/**
 * ikt-tools/tools/compile — the shared driver for consumer generate scripts.
 *
 * Every consumer's generate.js is the same loop: discover .ikt sources →
 * compile each (with app-specific meta/options) → report errors per file →
 * write output with a trailing newline → exit non-zero if anything failed.
 * That plumbing lives here; consumers keep ONLY their catalogs (META, targets,
 * output layout, appName).
 *
 *   const { discoverIktFiles, runCompileJobs } = require('ikt-tools/tools/compile');
 *
 *   const jobs = discoverIktFiles(SRC_DIR).map((f) => ({
 *     label: f.id,
 *     out: path.join(OUT_DIR, f.id + '.test.js'),
 *     run: () => ikt.compile(f.source, { lang: 'node', appName: 'MyApp', ...META[f.id] }),
 *   }));
 *   process.exit(runCompileJobs(jobs, { relativeTo: REPO_ROOT }) ? 1 : 0);
 */

const fs = require('fs');
const path = require('path');

/** Sorted .ikt sources in `dir` → [{ id, path, source }]. Empty array if dir absent. */
function discoverIktFiles(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names
    .filter((f) => f.endsWith('.ikt'))
    .sort()
    .map((f) => ({
      id: path.basename(f, '.ikt'),
      path: path.join(dir, f),
      source: fs.readFileSync(path.join(dir, f), 'utf8'),
    }));
}

/** mkdir -p + write, normalising to exactly one trailing newline. */
function writeGenerated(outPath, code) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, code.endsWith('\n') ? code : code + '\n');
}

/**
 * Run compile jobs: [{ label, out, run: () => ({ code, errors }) }].
 * Prints ✓/✗ per job (paths shown relative to `relativeTo` when given); a job
 * whose run() throws or returns errors is counted failed and nothing is
 * written; a job returning empty code is skipped with a note (e.g. a tag
 * filter matched nothing). Returns the number of failures.
 */
function runCompileJobs(jobs, { relativeTo } = {}) {
  const rel = (p) => (relativeTo ? path.relative(relativeTo, p) : p);
  let failed = 0;
  let written = 0;
  for (const job of jobs) {
    let result;
    try {
      result = job.run();
    } catch (e) {
      console.error(`✗ ${job.label}: ${e.message}`);
      failed++;
      continue;
    }
    if (result.errors && result.errors.length) {
      console.error(`✗ ${job.label}: ${result.errors.map((e) => e.message).join('; ')}`);
      failed++;
      continue;
    }
    if (!result.code) {
      console.log(`- ${job.label}: no output (skipped)`);
      continue;
    }
    writeGenerated(job.out, result.code);
    console.log(`✓ ${job.label.padEnd(14)} → ${rel(job.out)}`);
    written++;
  }
  console.log(`\n${written} file(s) generated${failed ? `, ${failed} FAILED` : ''}.`);
  return failed;
}

module.exports = { discoverIktFiles, writeGenerated, runCompileJobs };
