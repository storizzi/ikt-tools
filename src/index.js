'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { tokenize } = require('./tokenizer');
const { parse } = require('./parser');
const genNode = require('./generators/gen-node');
const genPython = require('./generators/gen-python');
const genBash = require('./generators/gen-bash');
const genTestplan = require('./generators/gen-testplan');
const genSwift = require('./generators/gen-swift');
const genKotlin = require('./generators/gen-kotlin');

const generators = {
  node: genNode,
  python: genPython,
  bash: genBash,
  swift: genSwift,
  kotlin: genKotlin,
};

/**
 * Generated node code must PARSE. A module that does not parse fails at LOAD,
 * before a single test registers, so the runner reports a load error (or, in a
 * harness that requires suites in a loop, nothing at all) for a file whose
 * compile had returned `errors: []`. That happened with a unit `fn` helper
 * emitted as a plain `function` around an `await`: the compiler said success,
 * the module said SyntaxError. So the compiler now checks its own output and
 * reports such a module as a compile ERROR (iktCode GENERATED_CODE_SYNTAX),
 * naming the generated line — a generator bug surfaced where it was made, not
 * as a mystery in whichever repo ran it next.
 *
 * Parse only: vm.Script compiles and never runs. Wrapped exactly as Node wraps a
 * CommonJS module, because that is how every node target is loaded.
 */
function nodeSyntaxErrors(code, lang) {
  if (lang !== 'node' || !code) return [];
  const filename = 'ikt-generated.js';
  try {
    new vm.Script(`(function (exports, require, module, __filename, __dirname) {\n${code}\n})`, { filename });
    return [];
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    const m = String(err.stack || '').match(new RegExp(`${filename}:(\\d+)`));
    const lineNo = m ? Number(m[1]) - 1 : null; // -1 for the wrapper's first line
    const lineText = lineNo ? (code.split('\n')[lineNo - 1] || '').trim() : '';
    const e = new Error(
      `IKT generated node code that does not parse: ${err.message}` +
      (lineNo ? ` (generated line ${lineNo}: ${lineText})` : '') +
      ' — this is a compiler bug; the source compiled, its output would not load.'
    );
    e.iktCode = 'GENERATED_CODE_SYNTAX';
    e.line = lineNo;
    return [e];
  }
}

/**
 * The python counterpart of nodeSyntaxErrors, for the same reason: a generated
 * module that does not parse fails at import, before any test registers. Parse
 * only (`ast.parse`, which never executes). Needs a python3 on PATH; without
 * one the check is skipped rather than failing the compile — the module will
 * still report its SyntaxError the moment anything imports it.
 *
 * Applied to unit modules only for now: turning it on for API suites could
 * newly fail consumers' existing builds, which is a separate decision.
 */
function pythonSyntaxErrors(code) {
  if (!code) return [];
  const { spawnSync } = require('child_process');
  const r = spawnSync('python3', ['-c',
    'import ast,sys\n'
    + 'try:\n    ast.parse(sys.stdin.read(), "ikt-generated.py")\n'
    + 'except SyntaxError as e:\n    print(e.lineno or 0); print(e.msg); sys.exit(3)'],
  { input: code, encoding: 'utf8' });
  if (r.error || r.status !== 3) return [];   // no python3, or it parsed
  const [lineStr, msg] = String(r.stdout).split('\n');
  const lineNo = Number(lineStr) || null;
  const lineText = lineNo ? (code.split('\n')[lineNo - 1] || '').trim() : '';
  const e = new Error(
    `IKT generated python code that does not parse: ${msg}` +
    (lineNo ? ` (generated line ${lineNo}: ${lineText})` : '') +
    ' — this is a compiler bug; the source compiled, its output would not import.'
  );
  e.iktCode = 'GENERATED_CODE_SYNTAX';
  e.line = lineNo;
  return [e];
}

/** Return the compile result, or the parse failure if its node code would not load. */
function checked(result, lang) {
  const codes = [result.code, ...Object.values(result.variants || {})];
  for (const c of codes) {
    const errs = nodeSyntaxErrors(c, lang);
    if (errs.length) return { ...result, code: '', errors: errs, generatedCode: c, variants: result.variants ? {} : result.variants };
  }
  return result;
}

/** The two mobile platforms. `"mobile"` is the neutral driver that covers both. */
const MOBILE_PLATFORMS = ['ios', 'android'];

// Cache for parsed ASTs during import resolution (keyed by absolute file path)
const _importCache = new Map();

/**
 * Debug logging helper — emits compile-time debug messages when options.debug is truthy.
 */
function debugLog(options, ...args) {
  if (options && options.debug) console.log('[IKT DEBUG]', ...args);
}

/**
 * Resolve imports in a parsed AST by reading and parsing referenced .ikt files.
 *
 * Import declarations like `import persona "name" from "file"` cause the compiler
 * to read and parse the referenced file, then merge the matching persona/scenario
 * declarations into the current AST.
 *
 * @param {object} ast - Parsed AST with ast.imports array
 * @param {object} options
 * @param {string} options.basePath - Directory of the source file (for resolving relative imports)
 * @param {Set}    [visited] - Set of absolute file paths being processed (circular import detection)
 */
function resolveImports(ast, options, visited) {
  const imports = ast.imports || [];
  if (imports.length === 0) return;

  const basePath = options.basePath;
  if (!basePath) {
    ast.errors = ast.errors || [];
    ast.errors.push(new Error('Cannot resolve imports: no basePath provided'));
    return;
  }

  debugLog(options, `Resolving ${imports.length} import(s) from ${basePath}`);

  visited = visited || new Set();
  // Store imported scenarios for `run scenario` resolution
  ast._importedScenarios = ast._importedScenarios || {};

  for (const imp of imports) {
    debugLog(options, `Resolving import: ${imp.importType} "${imp.name}" from "${imp.sourceFile}"`);

    // Resolve file path — try same directory, then parent, then scenarios/ and steps/ subdirs
    const candidates = [
      path.resolve(basePath, imp.sourceFile + '.ikt'),
      path.resolve(basePath, '..', imp.sourceFile + '.ikt'),
      path.resolve(basePath, 'scenarios', imp.sourceFile + '.ikt'),
      path.resolve(basePath, '..', 'scenarios', imp.sourceFile + '.ikt'),
    ];

    let resolvedPath = null;
    for (const candidate of candidates) {
      debugLog(options, `  Searching: ${candidate}`);
      if (fs.existsSync(candidate)) {
        resolvedPath = candidate;
        debugLog(options, `  Found: ${candidate}`);
        break;
      }
    }

    if (!resolvedPath) {
      debugLog(options, `  Not found in any candidate path`);
      ast.errors = ast.errors || [];
      ast.errors.push(new Error(`Import not found: "${imp.sourceFile}" (searched from ${basePath})`));
      continue;
    }

    // Circular import detection
    if (visited.has(resolvedPath)) {
      debugLog(options, `  Circular import detected: ${resolvedPath}`);
      ast.errors = ast.errors || [];
      ast.errors.push(new Error(`Circular import detected: "${imp.sourceFile}" (${resolvedPath})`));
      continue;
    }

    // Parse the imported file (with caching)
    let importedAst;
    if (_importCache.has(resolvedPath)) {
      debugLog(options, `  Using cached AST for: ${resolvedPath}`);
      importedAst = _importCache.get(resolvedPath);
    } else {
      debugLog(options, `  Parsing: ${resolvedPath}`);
      const source = fs.readFileSync(resolvedPath, 'utf8');
      const tokens = tokenize(source);
      importedAst = parse(tokens);
      if (importedAst.errors.length > 0) {
        ast.errors = ast.errors || [];
        ast.errors.push(new Error(`Parse errors in imported file "${imp.sourceFile}": ${importedAst.errors.map(e => e.message).join('; ')}`));
        continue;
      }
      _importCache.set(resolvedPath, importedAst);
      debugLog(options, `  Cached AST for: ${resolvedPath}`);

      // Recursively resolve imports in the imported file
      visited.add(resolvedPath);
      resolveImports(importedAst, { basePath: path.dirname(resolvedPath), debug: options.debug }, visited);
      visited.delete(resolvedPath);
    }

    if (imp.importType === 'persona') {
      const persona = (importedAst.personaDecls || []).find(p => p.name === imp.name);
      if (!persona) {
        ast.errors = ast.errors || [];
        ast.errors.push(new Error(`Persona "${imp.name}" not found in "${imp.sourceFile}"`));
        continue;
      }
      // Check for duplicates
      const existingNames = (ast.personaDecls || []).map(p => p.name);
      if (existingNames.includes(imp.name)) {
        ast.errors = ast.errors || [];
        ast.errors.push(new Error(`Duplicate persona "${imp.name}": already declared locally or imported`));
        continue;
      }
      ast.personaDecls = ast.personaDecls || [];
      ast.personaDecls.push(persona);
      debugLog(options, `  Merged persona "${imp.name}" into AST`);
    } else if (imp.importType === 'scenario') {
      const scenario = (importedAst.scenarios || []).find(s => s.name === imp.name);
      if (!scenario) {
        ast.errors = ast.errors || [];
        ast.errors.push(new Error(`Scenario "${imp.name}" not found in "${imp.sourceFile}"`));
        continue;
      }
      ast._importedScenarios[imp.name] = scenario;
      debugLog(options, `  Merged scenario "${imp.name}" into AST`);

      // Also pull in any persona declarations that the imported scenario references
      const personaNames = collectPersonaRefsFromScenario(scenario);
      for (const pName of personaNames) {
        const existingNames = (ast.personaDecls || []).map(p => p.name);
        if (!existingNames.includes(pName)) {
          const persona = (importedAst.personaDecls || []).find(p => p.name === pName);
          if (persona) {
            ast.personaDecls = ast.personaDecls || [];
            ast.personaDecls.push(persona);
            debugLog(options, `  Merged referenced persona "${pName}" into AST`);
          }
        }
      }

      // Also merge any imported scenarios that the imported scenario may `run`
      if (importedAst._importedScenarios) {
        for (const [name, sc] of Object.entries(importedAst._importedScenarios)) {
          if (!ast._importedScenarios[name]) {
            ast._importedScenarios[name] = sc;
            debugLog(options, `  Merged transitive scenario "${name}" into AST`);
          }
        }
      }
    }
  }
}

// What a persona may declare when the compile names no vocabulary: the item
// types of the app personas were first written for.
const DEFAULT_PERSONA_TYPES = ['board', 'list', 'card'];

/**
 * A persona's item types must be in options.personaTypes (default
 * DEFAULT_PERSONA_TYPES), its links must name declared refs, and a
 * `seed persona` must name a declared persona.
 */
function checkPersonas(ast, options) {
  const errors = [];
  const types = options.personaTypes || DEFAULT_PERSONA_TYPES;
  const declared = new Set((ast.personaDecls || []).map(p => p.name));
  for (const persona of ast.personaDecls || []) {
    const refs = new Set();
    const walk = (items) => {
      for (const item of items) {
        if (!types.includes(item.itemType)) {
          errors.push(new Error(`Unknown persona item type '${item.itemType}' in persona "${persona.name}" `
            + `(types: ${types.join(', ')}, link; a compile's personaTypes option sets them)`));
        }
        if (item.ref) refs.add(item.ref);
        walk(item.children || []);
      }
    };
    walk(persona.items);
    for (const link of persona.links) {
      for (const ref of [link.fromRef, link.toRef]) {
        if (!refs.has(ref)) errors.push(new Error(`Link "${link.title}" in persona "${persona.name}" names '${ref}', which no item declares with 'as'`));
      }
    }
  }
  const seen = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.type === 'PersonaSeed' && !declared.has(node.name)) {
      errors.push(new Error(`seed persona "${node.name}": no such persona (declare it, or import persona "${node.name}" from "<file>")`));
    }
    for (const key of Object.keys(node)) if (key !== 'personaDecls') visit(node[key]);
  };
  visit(ast);
  return errors;
}

/**
 * Collect persona names referenced by a scenario's clauses.
 */
function collectPersonaRefsFromScenario(scenario) {
  const names = new Set();
  for (const clause of scenario.clauses) {
    if (clause.personaName) names.add(clause.personaName);
    if (clause.type === 'AsBlock' && clause.clauses) {
      for (const ac of clause.clauses) {
        if (ac.personaName) names.add(ac.personaName);
      }
    }
  }
  return [...names];
}

/**
 * Clear the import cache (useful between test runs or watch mode).
 */
function clearImportCache() {
  _importCache.clear();
}

/**
 * Compile an IKT source string to target language code.
 * Handles suite files (existing), step files, and scenario files.
 *
 * @param {string} source  - IKT source code
 * @param {object} options
 * @param {string} options.lang - Target language: 'node' | 'python' | 'bash'
 * @param {string} options.displayName - Category display name
 * @param {string} options.description - Category description
 * @param {Array}  options.actions - Array of { id, version } for ACTIONS/VERSIONS
 * @param {string} [options.basePath] - Directory of the source file (for import resolution)
 * @returns {{ code: string, errors: Array, ast: object }}
 */
function compile(source, options = {}) {
  const tokens = tokenize(source);
  const ast = parse(tokens);

  if (ast.errors.length > 0) {
    return { code: '', errors: ast.errors, ast };
  }

  // Resolve imports before generation
  if (ast.imports && ast.imports.length > 0) {
    resolveImports(ast, options);
    if (ast.errors && ast.errors.length > 0) {
      return { code: '', errors: ast.errors, ast };
    }
  }

  const personaErrors = checkPersonas(ast, options);
  if (personaErrors.length) return { code: '', errors: personaErrors, ast };

  const lang = options.lang || 'node';
  const gen = generators[lang];
  if (!gen) {
    return { code: '', errors: [new Error(`Unknown language: ${lang}`)], ast };
  }

  // Route based on what the AST contains
  const hasSteps = ast.stepDefs && ast.stepDefs.length > 0;
  const hasScenarios = ast.scenarios && ast.scenarios.length > 0;
  const hasSuites = ast.suites && ast.suites.length > 0;
  const hasPersonas = ast.personaDecls && ast.personaDecls.length > 0;
  const hasTestPlans = ast.testPlans && ast.testPlans.length > 0;
  const hasUnits = ast.units && ast.units.length > 0;
  const hasNativeUnits = ast.unitSuites && ast.unitSuites.length > 0;

  // Test plan files → compile to JSON + orchestration script
  if (hasTestPlans) {
    const code = genTestplan.generate(ast, options);
    return { code, errors: [], ast };
  }

  // Native unit-test suites → XCTest / JUnit (gen-swift / gen-kotlin)
  if (hasNativeUnits) {
    if (lang !== 'swift' && lang !== 'kotlin') {
      return { code: '', errors: [new Error(`Native unit suites compile to lang 'swift' or 'kotlin' (got '${lang}')`)], ast };
    }
    const code = gen.generateUnit(ast, options);
    return { code, errors: [], ast };
  }

  // Unit files → compile to a jest test module
  if (hasUnits) {
    if (!gen.generateUnit) {
      return { code: '', errors: [new Error(`Generator '${lang}' does not support unit tests`)], ast };
    }
    const code = gen.generateUnit(ast, options);
    return checked({ code, errors: [], ast }, lang);
  }

  // Step-only files → compile step definitions
  if (hasSteps && !hasScenarios && !hasSuites) {
    if (!gen.generateSteps) {
      return { code: '', errors: [new Error(`Generator '${lang}' does not support step definitions`)], ast };
    }
    const code = gen.generateSteps(ast, options);
    return checked({ code, errors: [], ast }, lang);
  }

  // Scenario files (may also contain inline step defs)
  if (hasScenarios) {
    if (!gen.generateScenario) {
      return { code: '', errors: [new Error(`Generator '${lang}' does not support scenarios`)], ast };
    }
    const code = gen.generateScenario(ast, options);
    return checked({ code, errors: [], ast }, lang);
  }

  // Default: suite files (existing behavior)
  if (!gen.generate) {
    return { code: '', errors: [new Error(`Generator '${lang}' does not support suite files`)], ast };
  }
  const code = gen.generate(ast, {
    ...options,
    actions: options.actions || [],
  });

  return checked({ code, errors: [], ast }, lang);
}

/**
 * Compile step definition files separately.
 *
 * @param {string} source - IKT source containing step definitions
 * @param {object} options
 * @param {string} options.lang - Target language
 * @returns {{ code: string, errors: Array, ast: object }}
 */
function compileSteps(source, options = {}) {
  const tokens = tokenize(source);
  const ast = parse(tokens);

  if (ast.errors.length > 0) {
    return { code: '', errors: ast.errors, ast };
  }

  const lang = options.lang || 'node';
  const gen = generators[lang];
  if (!gen || !gen.generateSteps) {
    return { code: '', errors: [new Error(`Generator '${lang}' does not support step definitions`)], ast };
  }

  const code = gen.generateSteps(ast, options);
  return checked({ code, errors: [], ast }, lang);
}

/**
 * Compile scenario files, with external step definitions.
 *
 * @param {string} source - IKT source containing scenarios
 * @param {object} options
 * @param {string} options.lang - Target language
 * @param {Array}  options.stepModules - Array of { varName, path, module } for step imports
 *   (node requires `path`; python imports `module`, a dotted name such as `steps.common`)
 * @param {string} [options.basePath] - Directory of the source file (for import resolution)
 * @param {string} [options.platform] - For multi-platform UI scenarios (e.g. tagged
 *   @ios @android): emit ONLY this platform's variant. Errors if the scenario does
 *   not carry that platform tag.
 * @returns {{ code: string, errors: Array, ast: object, platforms: string[], variants: object }}
 *   `code` is the PRIMARY variant (first platform tag in canonical ios→android→desktop
 *   order — byte-identical to the historic output for single-platform files).
 *   `platforms` lists the scenario's platform tags in canonical order ([] for web).
 *   `variants` maps each platform to its generated code (empty object for web files).
 */
function compileScenario(source, options = {}) {
  const tokens = tokenize(source);
  const ast = parse(tokens);

  if (ast.errors.length > 0) {
    return { code: '', errors: ast.errors, ast, platforms: [], variants: {} };
  }

  // Resolve imports before generation
  if (ast.imports && ast.imports.length > 0) {
    resolveImports(ast, options);
    if (ast.errors && ast.errors.length > 0) {
      return { code: '', errors: ast.errors, ast, platforms: [], variants: {} };
    }
  }

  // Tag filtering — remove scenarios that don't match the requested tag
  if (options.tagFilter && ast.scenarios) {
    ast.scenarios = ast.scenarios.filter(s =>
      s.tags && s.tags.includes(options.tagFilter)
    );
    if (ast.scenarios.length === 0) {
      return { code: '', errors: [], ast, platforms: [], variants: {} };
    }
  }

  const personaErrors = checkPersonas(ast, options);
  if (personaErrors.length) return { code: '', errors: personaErrors, ast, platforms: [], variants: {} };

  const lang = options.lang || 'node';
  const gen = generators[lang];
  if (!gen || !gen.generateScenario) {
    return { code: '', errors: [new Error(`Generator '${lang}' does not support scenarios`)], ast, platforms: [], variants: {} };
  }

  // Python imports a step module by its dotted name (`steps.common`), not by the
  // path node uses; without one the generator wrote `from undefined import …`.
  if (lang === 'python') {
    const nameless = (options.stepModules || []).filter((m) => !m.module);
    if (nameless.length) {
      return { code: '', errors: nameless.map((m) => new Error(
        `stepModules: "${m.varName}" has no \`module\`: python imports steps by module name, e.g. { varName: '${m.varName}', path: '../steps/common', module: 'steps.common' }`
      )), ast, platforms: [], variants: {} };
    }
  }

  // Platform tags of the first UI scenario ([] for non-UI files or generators
  // without multi-platform support).
  const platforms = gen.getUIScenarioPlatforms ? gen.getUIScenarioPlatforms(ast) : [];

  // A scenario tagged for BOTH mobile platforms must not pin its driver to one
  // of them.
  //
  // The per-platform variants differ only in the platform line the generator
  // emits; the profile block is copied into every one of them verbatim. So a
  // scenario tagged `@ios @android` whose profile says `driver: "ios"` compiles
  // to an `.android.js` that still declares the iOS driver — and the runner
  // dutifully launches an iOS simulator for it. The android variant exists, is
  // runnable, reports itself as an android test, and never touches Android.
  // Nothing downstream can tell the difference, which is why it is caught here.
  //
  // `"mobile"` is the fix, and it is a real one: the runner resolves that driver
  // per variant. Scoped deliberately to the ios/android pair — that is the
  // combination the runner knows how to resolve, so it is the only one where
  // this can be reported with a fix that actually works.
  if (MOBILE_PLATFORMS.every((p) => platforms.includes(p))) {
    const pinned = (ast.profileDecls || []).filter(
      (profile) => profile && MOBILE_PLATFORMS.includes(profile.driver)
    );
    if (pinned.length > 0) {
      const names = pinned.map((profile) => `"${profile.name}" (driver: "${profile.driver}")`).join(', ');
      return {
        code: '',
        errors: [new Error(
          `Scenario is tagged @ios @android but profile ${names} pins one device. ` +
          'Both variants would carry that driver and run on THAT device regardless of their tag. ' +
          'Use driver: "mobile" — the runner resolves it per variant — or tag the scenario for the single platform it really targets.'
        )],
        ast,
        platforms,
        variants: {},
      };
    }
  }

  if (options.platform) {
    if (!platforms.includes(options.platform)) {
      return {
        code: '',
        errors: [new Error(
          `Scenario is not tagged @${options.platform} (platforms: ${platforms.length ? platforms.map(p => '@' + p).join(' ') : 'none'})`
        )],
        ast,
        platforms,
        variants: {},
      };
    }
    const code = gen.generateScenario(ast, options);
    return checked({ code, errors: [], ast, platforms, variants: { [options.platform]: code } }, lang);
  }

  // Primary variant: no platform override — first tag in canonical order, which is
  // byte-identical to the historic output for every existing single-platform file.
  const code = gen.generateScenario(ast, options);
  const variants = {};
  if (platforms.length > 0) {
    variants[platforms[0]] = code;
    for (const platform of platforms.slice(1)) {
      variants[platform] = gen.generateScenario(ast, { ...options, platform, _variantPass: true });
    }
  }
  return checked({ code, errors: [], ast, platforms, variants }, lang);
}

/**
 * Compile a unit-test file (IKT `unit` blocks).
 * lang 'node' → jest module, lang 'python' → a module on runtime/python/ikt_unit.py (both
 * jest-kind units); lang 'swift'/'kotlin' → XCTest/JUnit (native-kind units).
 *
 * @param {string} source - IKT source containing `unit` blocks
 * @param {object} options
 * @param {string} options.lang - Target language ('node' | 'swift' | 'kotlin')
 * @returns {{ code: string, errors: Array, ast: object }}
 */
function compileUnit(source, options = {}) {
  const tokens = tokenize(source);
  const ast = parse(tokens);

  if (ast.errors.length > 0) {
    return { code: '', errors: ast.errors, ast };
  }

  const lang = options.lang || 'node';
  const gen = generators[lang];
  if (!gen || !gen.generateUnit) {
    return { code: '', errors: [new Error(`Generator '${lang}' does not support unit tests`)], ast };
  }
  if ((lang === 'node' || lang === 'python') && (!ast.units || ast.units.length === 0) && ast.unitSuites && ast.unitSuites.length > 0) {
    return { code: '', errors: [new Error(`File contains only native unit suites — compile with lang 'swift' or 'kotlin'`)], ast };
  }

  let code;
  try {
    code = gen.generateUnit(ast, options);
  } catch (err) {
    // Generation-time semantic errors (e.g. two units binding one name to two
    // modules) surface as errors, not as emitted code that fails to parse later.
    return { code: '', errors: [err], ast };
  }
  if (lang === 'python') {
    const errs = pythonSyntaxErrors(code);
    if (errs.length) return { code: '', errors: errs, ast, generatedCode: code };
  }
  return checked({ code, errors: [], ast }, lang);
}

// The package version, so a generate script can stamp or check what compiled its output.
const { version } = require('../package.json');

module.exports = { version, compile, compileSteps, compileScenario, compileUnit, tokenize, parse, generators, clearImportCache };
