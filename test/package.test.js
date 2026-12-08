'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

test('npm package contains the linked setup and WIF documentation', () => {
  const command = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const output = execFileSync(command, ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8'
  });
  const files = new Set(JSON.parse(output)[0].files.map((file) => file.path));
  for (const file of [
    'docs/pre-publishing-checklist.md',
    'docs/integration-setup.md',
    'docs/live-spike.md',
    'docs/wif-irsa-runbook.md',
    'docs/flows/wif-smoke.json'
  ]) {
    assert.ok(files.has(file), `${file} is missing from the package`);
  }
});
