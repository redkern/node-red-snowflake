'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createChunkCollector, executeWithLimit, makeQueryTag, normalizeRows, readRows } = require('../lib/query');
const { makeErrorMessage, validateBinds } = require('../nodes/query');

test('sanitizes and caps query tags at Snowflake limit', () => {
  assert.equal(makeQueryTag('base', 'orders;prod=x', 'query=node').includes(';prod=x'), false);
  assert.equal(makeQueryTag('x'.repeat(2100), 'flow', 'node').length, 2000);
});

test('reads at most maxRows and cancels after observing the extra row', async () => {
  const stream = new EventEmitter();
  stream.pause = () => {};
  stream.destroy = () => {};
  let cancelCount = 0;
  const resultPromise = readRows({ streamRows: () => stream }, 2, async () => { cancelCount += 1; });
  stream.emit('data', { id: 1 });
  stream.emit('data', { id: 2 });
  stream.emit('data', { id: 3 });
  const result = await resultPromise;
  assert.deepEqual(result.rows, [{ id: 1 }, { id: 2 }]);
  assert.equal(result.truncated, true);
  assert.equal(cancelCount, 1);
});

test('streams rows incrementally without retaining the result array', async () => {
  const stream = new EventEmitter();
  stream.pause = () => {};
  stream.destroy = () => {};
  const received = [];
  let settled = false;
  const resultPromise = readRows({ streamRows: () => stream }, 10, undefined, {
    collectRows: false,
    onRow: (row, index) => received.push([index, row])
  }).then((result) => {
    settled = true;
    return result;
  });
  stream.emit('data', { id: 1 });
  assert.equal(settled, false);
  stream.emit('data', { id: 2 });
  stream.emit('end');
  const result = await resultPromise;
  assert.deepEqual(received, [[0, { id: 1 }], [1, { id: 2 }]]);
  assert.deepEqual(result.rows, []);
  assert.equal(result.rowCount, 2);
});

test('holds one chunk to mark exactly the final chunk and bounds buffered rows', () => {
  const emitted = [];
  const collector = createChunkCollector(2, (rows, chunk) => emitted.push({ rows, chunk }));
  collector.push(1);
  collector.push(2);
  assert.equal(emitted.length, 0);
  collector.push(3);
  assert.deepEqual(emitted, [{ rows: [1, 2], chunk: { index: 0, last: false } }]);
  assert.equal(collector.bufferedRows, 1);
  collector.push(4);
  collector.push(5);
  assert.equal(collector.bufferedRows <= 4, true);
  assert.equal(collector.finish(), 5);
  assert.deepEqual(emitted, [
    { rows: [1, 2], chunk: { index: 0, last: false } },
    { rows: [3, 4], chunk: { index: 1, last: false } },
    { rows: [5], chunk: { index: 2, last: true } }
  ]);
  assert.equal(emitted.filter(({ chunk }) => chunk.last).length, 1);
});

test('marks an exact-size and an empty result as final', () => {
  const exact = [];
  const exactCollector = createChunkCollector(2, (rows, chunk) => exact.push({ rows, chunk }));
  exactCollector.push('a');
  exactCollector.push('b');
  exactCollector.finish();
  assert.deepEqual(exact, [{ rows: ['a', 'b'], chunk: { index: 0, last: true } }]);

  const empty = [];
  createChunkCollector(2, (rows, chunk) => empty.push({ rows, chunk })).finish();
  assert.deepEqual(empty, [{ rows: [], chunk: { index: 0, last: true } }]);
});

test('waits for statement cancellation before rejecting a timed-out query', async () => {
  let cancelFinished = false;
  const connection = {
    execute(options) {
      const statement = {
        getQueryId: () => 'query-id',
        cancel(callback) {
          setTimeout(() => {
            cancelFinished = true;
            callback();
          }, 5);
        }
      };
      setTimeout(() => options.complete(null, statement), 25);
      return statement;
    }
  };
  await assert.rejects(executeWithLimit(connection, {
    sql: 'SELECT SYSTEM$WAIT(10)',
    maxRows: 10,
    timeoutMs: 10,
    parameters: {}
  }), { code: 'SNOWFLAKE_STATEMENT_TIMEOUT' });
  assert.equal(cancelFinished, true);
});

test('registers and removes the active statement around execution', async () => {
  const active = new Map();
  const statement = {
    getQueryId: () => 'tracked-query',
    streamRows: () => require('node:stream').Readable.from([])
  };
  const connection = {
    execute(options) {
      process.nextTick(() => options.complete(null, statement));
      return statement;
    }
  };
  const connectionRef = {};
  const result = await executeWithLimit(connection, {
    sql: 'PUT file:///tmp/data @stage',
    maxRows: 10,
    timeoutMs: 1000,
    parameters: {},
    onStatement: (activeStatement) => active.set(activeStatement, connectionRef),
    onSettled: (activeStatement) => active.delete(activeStatement)
  });
  assert.equal(result.queryId, 'tracked-query');
  assert.equal(active.size, 0);
});

test('preserves queryId when failOnTruncate turns the row cap into an error', async () => {
  const statement = {
    getQueryId: () => 'truncated-query',
    streamRows: () => require('node:stream').Readable.from([{ id: 1 }, { id: 2 }])
  };
  const connection = {
    execute(options) {
      process.nextTick(() => options.complete(null, statement));
      return statement;
    }
  };
  await assert.rejects(executeWithLimit(connection, {
    sql: 'SELECT 1', maxRows: 1, timeoutMs: 1000, failOnTruncate: true, parameters: {}
  }), (error) => error.code === 'SNOWFLAKE_RESULT_TOO_LARGE' && error.queryId === 'truncated-query');
});

test('preserves queryId supplied with an execute callback error', async () => {
  const statement = { getQueryId: () => 'callback-error-query' };
  const connection = {
    execute(options) {
      process.nextTick(() => options.complete(Object.assign(new Error('query failed'), { code: '002003' }), statement));
      return statement;
    }
  };
  await assert.rejects(executeWithLimit(connection, {
    sql: 'SELECT MISSING', maxRows: 10, timeoutMs: 1000, parameters: {}
  }), (error) => error.code === '002003' && error.queryId === 'callback-error-query');
});

test('normalizes NUMBER and DATE columns without changing numeric-looking VARCHAR', () => {
  const columns = [
    { getName: () => 'SMALL', isNumber: () => true, getScale: () => 0, getPrecision: () => 38 },
    { getName: () => 'LARGE', isNumber: () => true, getScale: () => 0, getPrecision: () => 38 },
    { getName: () => 'DECIMAL', isNumber: () => true, getScale: () => 2, getPrecision: () => 38 },
    { getName: () => 'WHEN', isNumber: () => false, isDate: () => true },
    { getName: () => 'TEXT', isNumber: () => false }
  ];
  const row = { SMALL: '42', LARGE: '9007199254740993', DECIMAL: '12345678901234567890.12', WHEN: new Date('2024-01-02T03:04:05.000Z'), TEXT: '123' };
  assert.deepEqual(normalizeRows([row], { getColumns: () => columns }), [{
    SMALL: 42,
    LARGE: '9007199254740993',
    DECIMAL: '12345678901234567890.12',
    WHEN: '2024-01-02T03:04:05.000Z',
    TEXT: '123'
  }]);
});

test('normalizes Snowflake NUMBER null sentinel to null', () => {
  const columns = [
    { getName: () => 'VALUE', isNumber: () => true, getScale: () => 0, getPrecision: () => 38 }
  ];
  const statement = { getColumns: () => columns };

  assert.deepEqual(normalizeRows([{ VALUE: 'NULL' }], statement), [{ VALUE: null }]);
  assert.deepEqual(normalizeRows([{ VALUE: 'NULL' }], statement, 'number'), [{ VALUE: null }]);
});

test('limits array binding to INSERT and configured row/value limits', () => {
  const defaults = { maxBatchRows: 2, arrayBindingThreshold: 4, allowStageBinding: false };
  assert.deepEqual(validateBinds([[1, 2], [3, 4]], 'INSERT INTO T VALUES (?, ?)', {}, defaults), [[1, 2], [3, 4]]);
  assert.throws(() => validateBinds([[1]], 'SELECT ?', {}, defaults), { code: 'SNOWFLAKE_ARRAY_BINDING_UNSUPPORTED' });
  assert.throws(() => validateBinds([[1], [2], [3]], 'INSERT INTO T VALUES (?)', {}, defaults), { code: 'SNOWFLAKE_BATCH_TOO_LARGE' });
});

test('formats error output with the Node-RED Catch source count', () => {
  const errorMessage = makeErrorMessage({ payload: 'input' }, Object.assign(new Error('bad query'), {
    code: 'SNOWFLAKE_QUERY_ERROR', nodeId: 'query-1', nodeName: 'lookup'
  }));
  assert.deepEqual(errorMessage.error.source, {
    id: 'query-1', type: 'redkern-snowflake-query', name: 'lookup', count: 1
  });
});