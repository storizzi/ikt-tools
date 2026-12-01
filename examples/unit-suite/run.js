const fs = require('fs');
const path = require('path');
const fw = require('ikt-tools/runtime/node');

const dir = path.join(__dirname, 'generated');
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.test.js'))) require(path.join(dir, f));
fw.run({}).then(({ failed }) => process.exit(failed ? 1 : 0));
