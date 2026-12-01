const fs = require('fs');
const path = require('path');
const fw = require('./helpers/test-framework');
const { createClient } = require('./helpers/client');
const actions = require('./actions');
const createServer = require('./server');

const dir = path.join(__dirname, 'generated');
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.test.js'))) require(path.join(dir, f));

const server = createServer().listen(0, async () => {
  const client = createClient(`http://localhost:${server.address().port}`, actions);
  const { failed } = await fw.run({ client });
  server.close();
  process.exit(failed ? 1 : 0);
});
