'use strict';
/**
 * ikt-tools/runtime/inventory — which projects use ikt, and where.
 *
 * ~/.ikt/inventory.json maps a project name to its repo root. What a project RUNS is not kept
 * here: it lives in the project's own `ikt.project.js` at the repo root, under version control,
 * so the inventory never goes stale against the code. `ikt register <dir>` adds a project;
 * every run through the tier engine also registers its project, so the inventory fills itself.
 *
 * ikt.project.js exports a function that receives the tier helpers (runtime/tiers `helpers`) and
 * returns { name, description?, tiers: [...], groups?, required?, requireEnv?, requireMatch? }.
 */
const fs = require('fs');
const path = require('path');
const { homePath, readJson, writeJson } = require('./home');

const CONFIG_FILE = 'ikt.project.js';

function inventoryFile() { return homePath('inventory.json'); }

function readInventory() {
  const inv = readJson(inventoryFile(), {});
  inv.projects = inv.projects || {};
  return inv;
}

/** Load a project's config from its repo root. */
function loadProject(root) {
  const file = path.join(root, CONFIG_FILE);
  if (!fs.existsSync(file)) throw new Error(`no ${CONFIG_FILE} in ${root}`);
  delete require.cache[require.resolve(file)];
  const exported = require(file);
  const helpers = require('./tiers').helpers(root);
  const config = typeof exported === 'function' ? exported(helpers) : exported;
  if (!config || !config.name || !Array.isArray(config.tiers)) throw new Error(`${file} must give { name, tiers: [...] }`);
  return { ...config, root, file };
}

/** Add (or refresh) a project in the inventory. Returns its entry. */
function register(root, { config } = {}) {
  root = path.resolve(root);
  const cfg = config || loadProject(root);
  const inv = readInventory();
  const prev = inv.projects[cfg.name] || {};
  inv.projects[cfg.name] = {
    root,
    description: cfg.description || prev.description || '',
    tiers: cfg.tiers.map((t) => t.id),
    registeredAt: prev.registeredAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  writeJson(inventoryFile(), inv);
  return inv.projects[cfg.name];
}

function unregister(name) {
  const inv = readInventory();
  const had = Boolean(inv.projects[name]);
  delete inv.projects[name];
  writeJson(inventoryFile(), inv);
  return had;
}

function listProjects() {
  return Object.entries(readInventory().projects).map(([name, p]) => ({ name, ...p, present: fs.existsSync(path.join(p.root, CONFIG_FILE)) }));
}

/** A project by name, or by a directory inside it. */
function findProject(nameOrDir) {
  const inv = readInventory();
  if (inv.projects[nameOrDir]) return { name: nameOrDir, ...inv.projects[nameOrDir] };
  let dir = path.resolve(nameOrDir || '.');
  for (;;) {
    if (fs.existsSync(path.join(dir, CONFIG_FILE))) return { name: loadProject(dir).name, root: dir };
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

module.exports = { CONFIG_FILE, readInventory, loadProject, register, unregister, listProjects, findProject };
