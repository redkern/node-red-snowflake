'use strict';

const { spawnSync } = require('node:child_process');

const env = { ...process.env, SNOWFLAKE_READONLY_TEST: '1' };
delete env.SNOWFLAKE_SPIKE_REPORT;

const result = spawnSync(process.execPath, [
  '--unhandled-rejections=strict', '--test', '--test-force-exit',
  '--test-name-pattern=^READONLY ', 'test/integration/spike.test.js'
], {
  env,
  stdio: 'inherit'
});

if (result.error) throw result.error;
process.exitCode = result.status === null ? 1 : result.status;
