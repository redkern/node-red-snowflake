'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');
const kit = require('@redkern/node-red-kit');
const registerQuery = require('../nodes/query');

const MAX_P99_MS = 5;

function createMockConnection() {
  const columns = [{
    getName: () => 'VALUE',
    isNumber: () => true,
    getScale: () => 0,
    getPrecision: () => 10
  }];
  const statement = {
    getQueryId: () => 'nfr1-mock-query',
    getColumns: () => columns,
    streamRows: () => Readable.from([{ VALUE: '42' }])
  };
  return {
    execute(options) {
      process.nextTick(() => options.complete(null, statement));
      return statement;
    }
  };
}

function createRuntimeQuery(connection) {
  const registered = new Map();
  const configNode = {
    settings: {
      max: 1,
      startQueueTimeoutMs: 30000,
      acquireTimeoutMs: 30000,
      statementTimeoutS: 300,
      cancelGraceS: 10,
      retries: 0,
      maxRows: 10000,
      bigNumbersAs: 'string',
      queryTag: 'nodered:nfr'
    },
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => connection,
    release: async () => {}
  };
  function RuntimeNode() {}
  RuntimeNode.prototype = Object.create(EventEmitter.prototype);
  const RED = {
    settings: {},
    log: { error() {}, warn() {}, info() {}, debug() {} },
    nodes: {
      createNode(node, config) {
        Object.setPrototypeOf(node, RuntimeNode.prototype);
        EventEmitter.call(node);
        node.id = config.id;
        node.name = config.name || '';
        node.z = 'benchmark-flow';
        node.status = () => {};
        node.error = () => {};
      },
      registerType(name, constructor) { registered.set(name, constructor); },
      getNode(id) { return id === 'snowflake-config' ? configNode : undefined; }
    },
    util: { evaluateNodeProperty(value, type, _node, msg) { return type === 'msg' ? msg[value] : value; } }
  };
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  registerQuery(RED, rk, kit);
  const Query = registered.get('redkern-snowflake-query');
  return new Query({
    id: 'benchmark-query', snowflakeConfig: 'snowflake-config', sql: 'SELECT ? AS VALUE',
    bindsType: 'msg', binds: 'binds', errorMode: 'output', maxRows: 10000, retries: 0
  });
}

function runInput(node) {
  return new Promise((resolve, reject) => {
    node.emit('input', { payload: null, binds: [42] }, (msg) => resolve(msg), (error) => error ? reject(error) : resolve());
  });
}

test('keeps p99 local query overhead below 5ms with the mock driver', {
  skip: process.env.RUN_NFR_BENCHMARKS !== 'true' && 'Run npm run test:performance to measure the release gate'
}, async () => {
  const node = createRuntimeQuery(createMockConnection());
  for (let index = 0; index < 200; index += 1) await runInput(node);

  const samples = [];
  for (let index = 0; index < 2000; index += 1) {
    const start = process.hrtime.bigint();
    const msg = await runInput(node);
    assert.deepEqual(msg.payload, [{ VALUE: 42 }]);
    assert.equal(msg.redkern.snowflake.queryId, 'nfr1-mock-query');
    samples.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  await new Promise((resolve, reject) => node.emit('close', false, (error) => error ? reject(error) : resolve()));
  samples.sort((left, right) => left - right);
  const p99 = samples[Math.ceil(samples.length * 0.99) - 1];
  console.log(`mock query p99: ${p99.toFixed(3)}ms`);
  assert.ok(p99 <= MAX_P99_MS, `p99 overhead was ${p99.toFixed(3)}ms; maximum is ${MAX_P99_MS}ms`);
});