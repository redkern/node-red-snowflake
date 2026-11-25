'use strict';

const { spawnSync } = require('node:child_process');

const result = spawnSync(process.execPath, ['--expose-gc', '--unhandled-rejections=strict', '--test', 'test/memory.test.js'], {
  env: { ...process.env, RUN_NFR_BENCHMARKS: 'true' },
  stdio: 'inherit'
});

if (result.error) throw result.error;
process.exitCode = result.status === null ? 1 : result.status;