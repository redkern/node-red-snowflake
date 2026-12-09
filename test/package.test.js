'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

test('npm package contains documentation and scorecard examples for each node', () => {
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
    'docs/flows/wif-smoke.json',
    'examples/query.json',
    'examples/load.json'
  ]) {
    assert.ok(files.has(file), `${file} is missing from the package`);
  }
  for (const [file, type] of [
    ['examples/query.json', 'redkern-snowflake-query'],
    ['examples/load.json', 'redkern-snowflake-load']
  ]) {
    const flow = JSON.parse(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
    assert.ok(flow.some((node) => node.type === type), `${file} does not demonstrate ${type}`);
  }
});
