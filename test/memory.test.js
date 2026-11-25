'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const SnowflakeResult = require('snowflake-sdk/dist/lib/connection/result/result');
const SnowflakeRowStream = require('snowflake-sdk/dist/lib/connection/result/row_stream');
const { readRows } = require('../lib/query');

const MAX_RATIO = 2.5;
const REGRESSION_FACTOR = 1.1;
const MAX_RETAINED_HEAP_RATIO = 0.05;
const BASELINE_RATIOS = Object.freeze({ latin: 2.215, cyrillic: 2.242 });

function createSdkStream(rowsetBody, rowCount) {
  const rowNames = Array.from({ length: 10 }, (_, index) => `C${index}`);
  const rowtype = rowNames.map((name, index) => ({
    name,
    type: 'text',
    nullable: true,
    scale: 0,
    precision: 0,
    length: 256,
    byteLength: 256,
    collation: '',
    databaseName: 'BENCHMARK',
    schemaName: 'PUBLIC',
    tableName: 'ROWS',
    columnId: index + 1
  }));
  const connectionConfig = {
    getRowMode: () => 'object',
    getFetchAsString: () => undefined,
    rowStreamHighWaterMark: 16,
    getResultPrefetch: () => 0,
    getResultStreamInterrupts: () => 0
  };
  let result;
  const statement = { getColumns: () => result.getColumns() };
  result = new SnowflakeResult({
    response: {
      data: {
        rowtype,
        version: 1,
        returned: rowCount,
        total: rowCount,
        statementTypeId: 0,
        queryId: 'memory-benchmark',
        parameters: [],
        chunks: [{ rowCount, url: 'mock://result-chunk' }],
        rowset: []
      }
    },
    statement,
    services: {},
    connectionConfig
  });
  result._chunks[0]._rowsetAsString = rowsetBody;
  const context = new EventEmitter();
  context.result = result;
  context.isFetchingResult = false;
  context.connectionConfig = connectionConfig;
  return new SnowflakeRowStream(statement, context);
}

async function measureProfile(profile) {
  global.gc();
  const heapBefore = process.memoryUsage().heapUsed;
  let rowset = [];
  for (let rowIndex = 0; rowIndex < 10000; rowIndex += 1) {
    rowset.push(Array.from({ length: 10 }, (_, columnIndex) => {
      const suffix = profile === 'cyrillic' ? 'Київ-Дніпро-' + 'Ж'.repeat(84) : 'London-Paris-' + 'x'.repeat(84);
      return `${rowIndex}-${columnIndex}-${suffix}`;
    }));
  }
  let rowsetBody = JSON.stringify(rowset).slice(1, -1);
  rowset = null;
  let stream = createSdkStream(rowsetBody, 10000);
  rowsetBody = null;
  let { rows, truncated } = await readRows({ streamRows: () => stream }, 10000);
  let msg = { payload: rows };
  rows = null;
  const jsonBytes = Buffer.byteLength(JSON.stringify(msg.payload));
  global.gc();
  const heapWithMessage = process.memoryUsage().heapUsed;
  const heapRatio = (heapWithMessage - heapBefore) / jsonBytes;

  msg = null;
  stream = null;
  await new Promise((resolve) => setImmediate(resolve));
  global.gc();
  global.gc();
  const heapAfterRelease = process.memoryUsage().heapUsed;
  const releaseRatio = Math.max(0, heapAfterRelease - heapBefore) / heapBefore;

  return { profile, jsonBytes, heapRatio, releaseRatio, truncated };
}

test('meets SNF-NFR-2 for Latin and Cyrillic rows through Snowflake SDK 3.4.1', {
  skip: process.env.RUN_NFR_BENCHMARKS !== 'true' && 'Run npm run test:memory to measure the release gate'
}, async () => {
  assert.equal(typeof global.gc, 'function', 'NFR benchmark requires --expose-gc');
  for (const profile of ['latin', 'cyrillic']) {
    const result = await measureProfile(profile);
    const baselineRatio = BASELINE_RATIOS[profile];
    assert.equal(result.truncated, false, `${profile} profile unexpectedly truncated`);
    assert.ok(result.heapRatio <= MAX_RATIO,
      `${profile} profile used ${result.heapRatio.toFixed(3)}x JSON size; maximum is ${MAX_RATIO}x`);
    assert.ok(result.heapRatio <= baselineRatio * REGRESSION_FACTOR,
      `${profile} profile regressed to ${result.heapRatio.toFixed(3)}x from ${baselineRatio.toFixed(3)}x baseline`);
    assert.ok(result.releaseRatio <= MAX_RETAINED_HEAP_RATIO,
      `${profile} profile retained ${(result.releaseRatio * 100).toFixed(2)}% of pre-query heap after message release`);
    console.log(`${profile}: ${result.heapRatio.toFixed(3)}x JSON, release residual ${(result.releaseRatio * 100).toFixed(2)}%`);
  }
});