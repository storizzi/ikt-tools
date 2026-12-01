// The action catalog: what the API offers. IKT checks calls against it,
// and the client below is built from it.
module.exports = [
  { id: 'todos-create', version: '1.0.0', category: 'todos', method: 'POST', path: '/todos', pathParams: [], hasBody: true },
  { id: 'todos-get', version: '1.0.0', category: 'todos', method: 'GET', path: '/todos/{id}', pathParams: ['id'], hasBody: false },
];
