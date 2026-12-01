'use strict';
/**
 * Suite-level environment variation — the runtime half of `with config { … }`
 * and `with flags { … }`.
 *
 * WHY THE COMPILER OWNS BOTH HALVES
 * ---------------------------------
 * Varying a server setting inside a test is easy; putting it back is not, and
 * the corpus proves it. Hand-written overrides mutate in a test body and restore
 * in a trailing test, so an assertion that fires early leaves the system changed
 * for every suite that runs after it — and for the developer's machine
 * afterwards. One suite really did leave `SYNC_MAX_CHANGES_PER_RESPONSE=2` in a
 * checked-in `.env`, capping every later sync at two changes per response.
 *
 * So the language, not the author, owns the pair:
 *   - the apply runs in a `before` hook registered FIRST, so it happens before
 *     any of the suite's own setup;
 *   - the restore runs in an `after` hook registered LAST, so it happens after
 *     the suite's own teardown;
 *   - the restore runs even when a `before` hook or a test threw (see the
 *     matching change in runSuites — afters used to be skipped entirely when a
 *     before failed, which is exactly when an override is most likely stranded);
 *   - the restore puts back the value that was there, not "the default".
 *
 * THE `target` HAZARD, IN ONE PLACE
 * ---------------------------------
 * The admin config API is asymmetric, and the asymmetry is invisible at the call
 * site: `PUT /admin/config/:key` defaults to `target: "env"` (it writes the
 * server's `.env` FILE — a permanent, checked-out change), while
 * `DELETE /admin/config/:key` defaults to `target: "json"` (a runtime overlay).
 * The obvious pair therefore writes `.env` and then deletes an overlay that was
 * never created: the override survives the test, the run, and the reboot.
 *
 * Everything here passes `target: "json"` EXPLICITLY in both directions. Nothing
 * this module does can write a file that outlives the process's own restore.
 *
 * APP-AGNOSTICISM
 * ---------------
 * The default transport speaks the admin REST shape of the app
 * this module was written for (the same seam as
 * gen-testplan). A consumer with different endpoints supplies `ctx.overrides`
 * with `{ readConfig, writeConfig, clearConfig, readFlag, writeFlag }` and this
 * module uses those instead — no fork, no branch on app name.
 */

const CONFIG_TARGET = 'json'; // never 'env' — see the hazard note above.

function requireProbe(ctx, what) {
  if (ctx && ctx.overrides) return null; // consumer transport takes over
  if (!ctx || !ctx.probe || typeof ctx.probe.json !== 'function') {
    throw new Error(`with ${what}: the harness provides no ctx.probe (or ctx.overrides) to reach the admin API with`);
  }
  if (!ctx.accessToken) {
    throw new Error(`with ${what}: no ctx.accessToken — suite-level overrides need an ADMIN context`);
  }
  return ctx.probe;
}

function unwrap(res) {
  const body = res && res.body;
  if (body && typeof body === 'object' && 'data' in body) return body.data;
  return body;
}

function ensureOk(res, what) {
  if (!res || res.status < 200 || res.status >= 300) {
    const msg = (res && res.body && (res.body.message || res.body.error)) || (res && res.error) || 'no response';
    throw new Error(`${what} failed (HTTP ${res && res.status}): ${msg}`);
  }
  return res;
}

// --- default transport (admin REST) -------------------------------------------

const defaultTransport = {
  async readConfig(ctx, key) {
    const res = await ctx.probe.json(ctx.accessToken, 'GET', '/admin/config', { query: { search: key }, actionId: 'admin-config-list' });
    ensureOk(res, `with config: reading the current value of ${key}`);
    const data = unwrap(res) || {};
    const entries = Array.isArray(data) ? data : (data.entries || []);
    const entry = entries.find((e) => e && e.key === key);
    if (!entry) throw new Error(`with config: unknown config key "${key}" — it is not in the registry`);
    // `currentValue` is the JSON overlay specifically. `resolvedValue` folds in
    // process.env and the default, and restoring THAT would pin a value that was
    // never pinned — turning a temporary override into a permanent one by a
    // different route.
    return entry.currentValue === undefined ? null : entry.currentValue;
  },
  async writeConfig(ctx, key, value) {
    const res = await ctx.probe.json(ctx.accessToken, 'PUT', '/admin/config/:key', {
      pathParams: { key }, body: { value, target: CONFIG_TARGET }, actionId: 'admin-config-update',
    });
    ensureOk(res, `with config: setting ${key}`);
  },
  async clearConfig(ctx, key) {
    const res = await ctx.probe.json(ctx.accessToken, 'DELETE', '/admin/config/:key', {
      pathParams: { key }, body: { target: CONFIG_TARGET }, actionId: 'admin-config-remove',
    });
    ensureOk(res, `with config: clearing ${key}`);
  },
  async readFlag(ctx, id) {
    const res = await ctx.probe.json(ctx.accessToken, 'GET', '/admin/feature-flags/:id', {
      pathParams: { id }, actionId: 'admin-feature-flags-get',
    });
    if (res.status === 404) return null;
    ensureOk(res, `with flags: reading the current status of ${id}`);
    const data = unwrap(res) || {};
    return data.status || (data.flag && data.flag.status) || null;
  },
  async writeFlag(ctx, id, status) {
    const res = await ctx.probe.json(ctx.accessToken, 'PATCH', '/admin/feature-flags/:id/status', {
      pathParams: { id }, body: { status }, actionId: 'admin-feature-flags-update-status',
    });
    ensureOk(res, `with flags: setting ${id} to ${status}`);
  },
};

function transportFor(ctx) {
  return Object.assign({}, defaultTransport, (ctx && ctx.overrides) || {});
}

/**
 * Apply a suite's declared overrides and return a RESTORE TOKEN describing
 * exactly what to put back. The token is built key-by-key as each override is
 * applied, so a failure halfway through still restores the ones that landed.
 *
 * @param {object} ctx
 * @param {{config?: object, flags?: object}} spec
 * @returns {Promise<{config: Array, flags: Array}>}
 */
async function applyOverrides(ctx, spec) {
  const token = { config: [], flags: [] };
  const config = (spec && spec.config) || null;
  const flags = (spec && spec.flags) || null;
  const t = transportFor(ctx);

  try {
    if (config && Object.keys(config).length) {
      requireProbe(ctx, 'config');
      for (const [key, value] of Object.entries(config)) {
        const previous = await t.readConfig(ctx, key);
        token.config.push({ key, previous });   // recorded BEFORE the write
        await t.writeConfig(ctx, key, value);
      }
    }
    if (flags && Object.keys(flags).length) {
      requireProbe(ctx, 'flags');
      for (const [id, status] of Object.entries(flags)) {
        const previous = await t.readFlag(ctx, id);
        token.flags.push({ id, previous });
        await t.writeFlag(ctx, id, status);
      }
    }
  } catch (err) {
    // Undo whatever did land, then report. Leaving a half-applied override in
    // place would be the worst of both worlds: the suite is skipped AND the
    // system is changed.
    await restoreOverrides(ctx, token);
    throw err;
  }
  return token;
}

/**
 * Put back everything the token records. Never throws: a restore failure is
 * reported loudly but must not mask the test failure that is the real news, and
 * must not stop the remaining keys from being restored.
 */
async function restoreOverrides(ctx, token) {
  if (!token) return { restored: 0, failed: [] };
  const t = transportFor(ctx);
  const failed = [];
  let restored = 0;

  for (const { id, previous } of (token.flags || []).slice().reverse()) {
    try {
      if (previous === null || previous === undefined) {
        // The flag did not exist before this suite. There is no "delete a flag"
        // in the restore path on purpose — a suite that CREATES a flag should
        // own that in its own after hook; here the honest thing is to say so.
        failed.push(`flag "${id}" had no prior status and was left as the suite set it`);
      } else {
        await t.writeFlag(ctx, id, previous);
        restored++;
      }
    } catch (err) { failed.push(`flag "${id}": ${err.message}`); }
  }
  for (const { key, previous } of (token.config || []).slice().reverse()) {
    try {
      if (previous === null || previous === undefined) await t.clearConfig(ctx, key);
      else await t.writeConfig(ctx, key, previous);
      restored++;
    } catch (err) { failed.push(`config "${key}": ${err.message}`); }
  }

  if (failed.length) {
    console.error(`  ⚠ with config/flags: RESTORE INCOMPLETE — ${failed.join('; ')}`);
  }
  token.config = [];
  token.flags = [];
  return { restored, failed };
}

module.exports = { applyOverrides, restoreOverrides, defaultTransport, CONFIG_TARGET };
