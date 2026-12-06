"""The Python client the generated tests call, built from the same action
catalog as helpers/client.js. Generated Python snake_cases the method name:

    client.todos.todosCreate({...})  in the .ikt  ->  ctx["client"].todos.todos_create({...})

ikt_api.JsonClient does the HTTP and raises ikt_api.HttpError (with .status)
for a 4xx/5xx, which assert.statusError checks."""
import json
import urllib.parse
from types import SimpleNamespace

import ikt_api


def create_client(base_url, actions_path):
    http = ikt_api.JsonClient(base_url)
    with open(actions_path) as f:
        actions = json.load(f)
    groups = {}
    for a in actions:
        def call(*args, _a=a):
            args = list(args)
            path = _a["path"]
            for p in _a["pathParams"]:
                path = path.replace("{" + p + "}", urllib.parse.quote(str(args.pop(0)), safe=""))
            body = (args.pop(0) if args else {}) if _a["hasBody"] else None
            if _a["method"] in ("POST", "PUT", "PATCH") and body is None:
                body = {}
            return http.http(_a["method"], path, body)
        groups.setdefault(a["category"], {})[a["id"].replace("-", "_")] = call
    return SimpleNamespace(**{k: SimpleNamespace(**v) for k, v in groups.items()})
