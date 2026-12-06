// The Node client the generated tests call, built from the action catalog:
//   client.todos.todosCreate({ title })   ->  POST /api/todos
//   client.todos.todosGet("3")            ->  GET  /api/todos/3
// A path parameter is taken from the arguments first, then the body.
// A non-2xx answer throws an Error carrying .status, which assert.statusError checks.
const camel = (id) => id.replace(/-(\w)/g, (_, c) => c.toUpperCase());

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
