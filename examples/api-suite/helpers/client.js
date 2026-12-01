// A fetch client shaped the way generated code calls it:
// client.<category>.<camelCaseActionId>(...pathParams, body)
function camel(id) { return id.replace(/-(\w)/g, (_, c) => c.toUpperCase()); }

function createClient(baseUrl, actions) {
  const client = {};
  for (const a of actions) {
    (client[a.category] ||= {})[camel(a.id)] = async (...args) => {
      let path = a.path;
      for (const p of a.pathParams) path = path.replace(`{${p}}`, encodeURIComponent(args.shift()));
      const res = await fetch(baseUrl + path, {
        method: a.method,
        headers: { 'content-type': 'application/json' },
        body: a.hasBody ? JSON.stringify(args.shift() ?? {}) : undefined,
      });
      const json = await res.json();
      if (!res.ok) throw Object.assign(new Error(json.error || res.statusText), { status: res.status });
      return json;
    };
  }
  return client;
}
module.exports = { createClient };
