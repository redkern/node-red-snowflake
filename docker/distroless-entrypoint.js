'use strict';

const fs = require('node:fs');
const path = require('node:path');

const userDir = '/data';
const nodeModules = path.join(userDir, 'node_modules');
const flowFile = path.join(userDir, 'flows.json');
const nodeRed = '/opt/palette/docker/node_modules/node-red/red.js';

fs.mkdirSync(userDir, { recursive: true });
if (!fs.existsSync(nodeModules)) {
  fs.symlinkSync('/opt/palette/docker/node_modules', nodeModules, 'dir');
}
if (!fs.existsSync(flowFile)) {
  fs.copyFileSync('/opt/palette/docker/flows.json', flowFile);
}

process.argv = [
  process.execPath,
  nodeRed,
  '--userDir',
  userDir,
  '--settings',
  '/opt/palette/docker/settings.js'
];
require(nodeRed);
