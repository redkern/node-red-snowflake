'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const registryEntry = require.resolve('@node-red/registry/lib/externalModules.js');
const registryPackage = JSON.parse(fs.readFileSync(
  path.resolve(path.dirname(registryEntry), '..', 'package.json'),
  'utf8'
));
assert.equal(registryPackage.version, '5.0.10');

const original = [
  "const npmPackageJson = require.resolve('npm/package.json')",
  'const npmRoot = path.dirname(npmPackageJson);',
  "const npmCli = path.join(npmRoot, 'bin', 'npm-cli.js');"
].join('\n');
const replacement = "const npmCli = path.join(__dirname, 'npm-cli-disabled', 'npm-cli.js');";

for (const filename of ['externalModules.js', 'installer.js']) {
  const modulePath = path.join(path.dirname(registryEntry), filename);
  const source = fs.readFileSync(modulePath, 'utf8');
  assert.equal(source.split(original).length - 1, 1, `${filename} npm CLI reference changed`);
  fs.writeFileSync(modulePath, source.replace(original, replacement));
}
