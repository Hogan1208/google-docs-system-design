'use strict';
// Lets `node --test server/test/` work on Node versions that treat a directory argument as a module path:
// the directory resolves to this file, which loads every *.test.js next to it.
const fs = require('node:fs');
const path = require('node:path');
for (const f of fs.readdirSync(__dirname).sort()) if (f.endsWith('.test.js')) require(path.join(__dirname, f));
