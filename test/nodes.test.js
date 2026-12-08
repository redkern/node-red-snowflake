'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { generateKeyPairSync } = require('node:crypto');
const { mkdtemp, readdir, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const kit = require('@redkern/node-red-kit');
const registerConfig = require('../nodes/config');
const registerQuery = require('../nodes/query');
const registerLoad = require('../nodes/load');
const { Metrics } = require('../lib/metrics');

function makeNodeRed(configNode) {
  const registered = new Map();
  function RuntimeNode() {}
  RuntimeNode.prototype = Object.create(EventEmitter.prototype);
  return {
    registered,
    RED: {
      settings: {},
      log: { error() {}, warn() {}, info() {}, debug() {} },
      nodes: {
        createNode(node, config) {
          Object.setPrototypeOf(node, RuntimeNode.prototype);
          EventEmitter.call(node);
          node.id = config.id || 'test-node';
          node.type = config.type || 'redkern-snowflake-query';
          node.name = config.name || '';
          node.z = config.z || 'flow-id';
          node.credentials = config.credentials || {};
          node.status = () => {};
          node.error = () => {};
        },
        registerType(name, constructor, options) { registered.set(name, { constructor, options }); },
        getNode(id) { return id === 'snowflake-config' ? configNode : undefined; }
      },
      util: { evaluateNodeProperty(value, type, _node, msg) { return type === 'msg' ? msg[value] : value; } }
    }
  };
}

function closeNode(node) {
  return new Promise((resolve, reject) => node.emit('close', false, (error) => error ? reject(error) : resolve()));
}

function createQueryNode(snowflakeConfig, config) {
  const { RED, registered } = makeNodeRed(snowflakeConfig);
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  registerQuery(RED, rk, kit);
  const Query = registered.get('redkern-snowflake-query').constructor;
  return new Query(config);
}

function deliver(node, msg) {
  const sent = [];
  return new Promise((resolve) => {
    node.emit('input', msg, (value) => sent.push(value), (error) => resolve({ error, sent }));
  });
}

test('config node probes the pool at startup and closes it on redeploy', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const fakePool = new EventEmitter();
  let released = 0;
  let drained = false;
  let cleared = false;
  fakePool.available = 1;
  fakePool.acquire = async () => {
    fakePool.available = 0;
    return { isValidAsync: async () => true };
  };
  fakePool.release = async () => {
    await Promise.resolve();
    fakePool.available = 1;
    released += 1;
  };
  fakePool.drain = async () => { drained = true; };
  fakePool.clear = async () => { cleared = true; };
  fakePool.destroy = async () => {};
  const { RED, registered } = makeNodeRed();
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  const metrics = new Metrics();
  let poolOptions;
  registerConfig(RED, rk, {
    createPool: (_connectionOptions, options) => {
      poolOptions = options;
      return fakePool;
    }
  }, metrics);
  const config = registered.get('redkern-snowflake-config').constructor;
  const node = new config({
    id: 'snowflake-config', account: 'https://org-account.snowflakecomputing.com', username: 'service',
    authMethod: 'keypair', keySource: 'credentials', max: 4, min: 0, idleTimeoutMs: 6000000,
    credentials: { privateKey }
  });
  await node.ready;
  assert.equal(released, 1);
  assert.equal(poolOptions.idleTimeoutMillis, 6000000);
  assert.equal(node.settings.account, 'org-account');
  assert.match(node.fingerprint, /^SHA256:/);
  assert.equal(node.redactText(`driver echoed ${node.signingKey}`), 'driver echoed [REDACTED]');
  const acquired = await node.acquire();
  assert.match(metrics.exposition(), /redkern_snowflake_pool_connections\{config="snowflake-config",state="in_use"\} 1/);
  assert.match(metrics.exposition(), /redkern_snowflake_pool_connections\{config="snowflake-config",state="idle"\} 0/);
  await node.release(acquired);
  assert.match(metrics.exposition(), /redkern_snowflake_pool_connections\{config="snowflake-config",state="in_use"\} 0/);
  assert.match(metrics.exposition(), /redkern_snowflake_pool_connections\{config="snowflake-config",state="idle"\} 1/);
  await closeNode(node);
  assert.equal(drained, true);
  assert.equal(cleared, true);
});

test('surfaces factory auth failure to waiting acquire without a pool timeout or login loop', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const pool = new EventEmitter();
  let acquireCount = 0;
  let releaseCount = 0;
  pool.acquire = async () => {
    acquireCount += 1;
    if (acquireCount === 1) return { isValidAsync: async () => true };
    const authError = Object.assign(new Error('JWT authentication failed'), { code: '390100' });
    pool.emit('factoryCreateError', authError);
    throw authError;
  };
  pool.release = async () => { releaseCount += 1; };
  pool.drain = async () => {};
  pool.clear = async () => {};
  pool.destroy = async () => {};
  const { RED, registered } = makeNodeRed();
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  registerConfig(RED, rk, { createPool: () => pool });
  const Config = registered.get('redkern-snowflake-config').constructor;
  const configNode = new Config({
    id: 'snowflake-config', account: 'org-account', username: 'service',
    authMethod: 'keypair', keySource: 'credentials', min: 0, max: 1,
    credentials: { privateKey }
  });
  await configNode.ready;
  await assert.rejects(configNode.acquire(), { code: '390100' });
  const countAfterFailure = acquireCount;
  await assert.rejects(configNode.acquire(), { code: '390100' });
  assert.equal(acquireCount, countAfterFailure);
  assert.equal(acquireCount, 2);
  assert.equal(releaseCount, 1);
  await closeNode(configNode);
});

test('many concurrent acquires share one factory error listener and all receive the failure', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const pool = new EventEmitter();
  let first = true;
  const pending = [];
  pool.acquire = () => {
    if (first) { first = false; return Promise.resolve({ isValidAsync: async () => true }); }
    return new Promise((resolve) => pending.push(resolve));
  };
  pool.release = async () => {};
  pool.drain = async () => {};
  pool.clear = async () => {};
  pool.destroy = async () => {};
  const warnings = [];
  const onWarning = (warning) => warnings.push(warning.name);
  process.on('warning', onWarning);
  const { RED, registered } = makeNodeRed();
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  registerConfig(RED, rk, { createPool: () => pool });
  const Config = registered.get('redkern-snowflake-config').constructor;
  const configNode = new Config({
    id: 'fanout-config', account: 'org-account', username: 'service',
    authMethod: 'keypair', keySource: 'credentials', min: 0, max: 20,
    credentials: { privateKey }
  });
  try {
    await configNode.ready;
    const acquires = Array.from({ length: 15 }, () => configNode.acquire());
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(pool.listenerCount('factoryCreateError'), 1);
    pool.emit('factoryCreateError', Object.assign(new Error('auth'), { code: '390100' }));
    const results = await Promise.allSettled(acquires);
    assert.equal(results.every((result) => result.status === 'rejected' && result.reason.code === '390100'), true);
    assert.equal(configNode.factoryWaiters.size, 0);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(warnings.includes('MaxListenersExceededWarning'), false);
  } finally {
    process.off('warning', onWarning);
    for (const resolve of pending) resolve({});
    await closeNode(configNode);
  }
});

test('force-clears a config pool when drain exceeds its close budget', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const pool = new EventEmitter();
  let cleared = false;
  pool.acquire = async () => ({ isValidAsync: async () => true });
  pool.release = async () => {};
  pool.drain = () => new Promise(() => {});
  pool.clear = async () => { cleared = true; };
  pool.destroy = async () => {};
  const { RED, registered } = makeNodeRed();
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  registerConfig(RED, rk, { createPool: () => pool });
  const Config = registered.get('redkern-snowflake-config').constructor;
  const configNode = new Config({
    id: 'force-config-node', account: 'org-account', username: 'service',
    authMethod: 'keypair', keySource: 'credentials', min: 0, max: 1, closeDrainMs: 10,
    credentials: { privateKey }
  });
  await configNode.ready;
  await closeNode(configNode);
  assert.equal(cleared, true);
});

test('destroys a borrowed connection when statement cancel fails during config close', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const pool = new EventEmitter();
  const connection = { isValidAsync: async () => true };
  let destroyed = 0;
  pool.acquire = async () => connection;
  pool.release = async () => {};
  pool.drain = async () => {};
  pool.clear = async () => {};
  pool.destroy = async (value) => { assert.equal(value, connection); destroyed += 1; };
  const { RED, registered } = makeNodeRed();
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  registerConfig(RED, rk, { createPool: () => pool });
  const Config = registered.get('redkern-snowflake-config').constructor;
  const configNode = new Config({
    id: 'cancel-error-config-node', account: 'org-account', username: 'service',
    authMethod: 'keypair', keySource: 'credentials', min: 0, max: 1,
    credentials: { privateKey }
  });
  await configNode.ready;
  const borrowed = await configNode.acquire();
  const statement = { cancel(callback) { callback(new Error('cancel failed')); } };
  configNode.activeStatements.set(statement, borrowed);
  await closeNode(configNode);
  assert.equal(destroyed, 1);
});

test('legacy query keeps payload and emits current message fields from msg.sqlText', async () => {
  const configColumns = [{ getName: () => 'VALUE', isNumber: () => false }];
  const statement = {
    getQueryId: () => 'query-123',
    getColumns: () => configColumns,
    cancel(callback) { callback(); },
    streamRows: () => Readable.from([{ VALUE: 'ok' }])
  };
  const connection = {
    execute(options) {
      process.nextTick(() => options.complete(null, statement));
      return statement;
    }
  };
  const snowflakeConfig = {
    settings: {
      max: 4, queryTag: 'nodered:test', startQueueTimeoutMs: 30000, acquireTimeoutMs: 30000,
      statementTimeoutS: 300, cancelGraceS: 10, retries: 2, maxRows: 10000, bigNumbersAs: 'string'
    },
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => connection,
    release: async () => {}
  };
  const { RED, registered } = makeNodeRed(snowflakeConfig);
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  registerQuery(RED, rk, kit);
  const Query = registered.get('redkern-snowflake-query').constructor;
  const node = new Query({
    id: 'query-node', snowflakeConfig: 'snowflake-config', sql: '', bindsType: 'msg', binds: 'binds',
    allowMsgSql: true, legacyMsgFields: true, errorMode: 'legacy', name: 'lookup'
  });
  const payload = { original: true };
  const msg = { payload, sqlText: 'SELECT VALUE', binds: [] };
  const sent = [];
  await new Promise((resolve, reject) => {
    node.emit('input', msg, (value) => sent.push(value), (error) => error ? reject(error) : resolve());
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload, payload);
  assert.deepEqual(sent[0].results, [{ VALUE: 'ok' }]);
  assert.equal(sent[0].snoflakeMeta.success, true);
  assert.equal(sent[0].snoflakeMeta.sqlPreview, 'SELECT VALUE');
  assert.deepEqual(Object.keys(sent[0].snoflakeTimings).sort(), [
    'endTime', 'poolAcquiredTime', 'poolWaitMs', 'queryEndTime', 'queryExecMs', 'startTime', 'totalMs'
  ].sort());
  assert.equal(sent[0].redkern.snowflake.queryId, 'query-123');
  await closeNode(node);
});

test('query applies config session parameters per statement without overriding palette-owned parameters', async () => {
  let parameters;
  const statement = {
    getQueryId: () => 'session-query',
    getColumns: () => [],
    cancel(callback) { callback(); },
    streamRows: () => Readable.from([])
  };
  const connection = {
    execute(options) {
      parameters = options.parameters;
      process.nextTick(() => options.complete(null, statement));
      return statement;
    }
  };
  const snowflakeConfig = {
    settings: {
      max: 4, queryTag: 'base', startQueueTimeoutMs: 30000, acquireTimeoutMs: 30000,
      statementTimeoutS: 120, cancelGraceS: 10, retries: 0, maxRows: 10000, bigNumbersAs: 'string',
      sessionParameters: { TIMEZONE: 'UTC', WEEK_START: 1 }
    },
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => connection,
    release: async () => {}
  };
  const node = createQueryNode(snowflakeConfig, { id: 'session-node', snowflakeConfig: 'snowflake-config', sql: 'SELECT 1', errorMode: 'output' });
  const { error } = await deliver(node, { payload: null });
  assert.equal(error, undefined);
  assert.equal(parameters.TIMEZONE, 'UTC');
  assert.equal(parameters.WEEK_START, 1);
  assert.equal(parameters.MULTI_STATEMENT_COUNT, 1);
  assert.equal(parameters.STATEMENT_TIMEOUT_IN_SECONDS, 120);
  assert.match(parameters.QUERY_TAG, /^base;flow=/);
  await closeNode(node);
});

test('numeric snowflake-sdk error codes are routed as strings instead of crashing the error path', async () => {
  const connection = {
    execute(options) {
      process.nextTick(() => options.complete(Object.assign(new Error('Network error. Could not reach Snowflake.'), { code: 401001 })));
      return {};
    }
  };
  const snowflakeConfig = {
    settings: { max: 1, startQueueTimeoutMs: 30000, acquireTimeoutMs: 30000, statementTimeoutS: 30, cancelGraceS: 10, retries: 0, maxRows: 10 },
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => connection,
    release: async () => {}
  };
  const node = createQueryNode(snowflakeConfig, { id: 'numeric-code-node', snowflakeConfig: 'snowflake-config', sql: 'INSERT INTO T VALUES (1)', errorMode: 'output', retries: 0 });
  const { error, sent } = await deliver(node, { payload: null });
  assert.equal(error, undefined);
  assert.equal(sent[0][1].error.code, '401001');
  await closeNode(node);
});

test('query chunks emit before stream completion and mark only the final chunk', async () => {
  let streamEnded = false;
  let firstChunkBeforeEnd = false;
  const statement = {
    getQueryId: () => 'chunk-query',
    getColumns: () => [{ getName: () => 'VALUE', isNumber: () => false }],
    cancel(callback) { callback(); },
    streamRows: () => Readable.from((async function* generateRows() {
      try {
        yield { VALUE: 'a' };
        yield { VALUE: 'b' };
        yield { VALUE: 'c' };
        await new Promise((resolve) => setTimeout(resolve, 10));
        yield { VALUE: 'd' };
        yield { VALUE: 'e' };
      } finally {
        streamEnded = true;
      }
    })())
  };
  const connection = {
    execute(options) {
      process.nextTick(() => options.complete(null, statement));
      return statement;
    }
  };
  const snowflakeConfig = {
    settings: {
      max: 4, queryTag: 'nodered:test', startQueueTimeoutMs: 30000, acquireTimeoutMs: 30000,
      statementTimeoutS: 300, cancelGraceS: 10, retries: 2, maxRows: 10, chunkSize: 2, bigNumbersAs: 'string'
    },
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => connection,
    release: async () => {}
  };
  const { RED, registered } = makeNodeRed(snowflakeConfig);
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  registerQuery(RED, rk, kit);
  const Query = registered.get('redkern-snowflake-query').constructor;
  const node = new Query({
    id: 'chunk-query-node', snowflakeConfig: 'snowflake-config', sql: 'SELECT VALUE',
    resultMode: 'chunks', chunkSize: 2, maxRows: 10, errorMode: 'output'
  });
  const sent = [];
  await new Promise((resolve, reject) => {
    node.emit('input', { payload: 'unchanged' }, (value) => {
      sent.push(value);
      if (sent.length === 1) firstChunkBeforeEnd = !streamEnded;
    }, (error) => error ? reject(error) : resolve());
  });
  const chunks = sent.map((outputs) => outputs[0]);
  assert.equal(firstChunkBeforeEnd, true);
  assert.deepEqual(chunks.map((msg) => msg.payload.map((row) => row.VALUE)), [['a', 'b'], ['c', 'd'], ['e']]);
  assert.deepEqual(chunks.map((msg) => msg.redkern.snowflake.chunk), [
    { index: 0, last: false }, { index: 1, last: false }, { index: 2, last: true }
  ]);
  await closeNode(node);
});

test('query chunks do not retry a transient stream error after emitting rows', async () => {
  let executeCount = 0;
  const statement = {
    getQueryId: () => 'chunk-error-query',
    getColumns: () => [{ getName: () => 'VALUE', isNumber: () => false }],
    cancel(callback) { callback(); },
    streamRows: () => Readable.from((async function* generateRows() {
      yield { VALUE: 'a' };
      yield { VALUE: 'b' };
      yield { VALUE: 'c' };
      throw Object.assign(new Error('network reset'), { code: 'ECONNRESET' });
    })())
  };
  const connection = {
    execute(options) {
      executeCount += 1;
      process.nextTick(() => options.complete(null, statement));
      return statement;
    }
  };
  const snowflakeConfig = {
    settings: {
      max: 4, queryTag: 'nodered:test', startQueueTimeoutMs: 30000, acquireTimeoutMs: 30000,
      statementTimeoutS: 300, cancelGraceS: 10, retries: 2, maxRows: 10, chunkSize: 2, bigNumbersAs: 'string'
    },
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => connection,
    release: async () => {}
  };
  const { RED, registered } = makeNodeRed(snowflakeConfig);
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  registerQuery(RED, rk, kit);
  const Query = registered.get('redkern-snowflake-query').constructor;
  const node = new Query({
    id: 'chunk-error-node', snowflakeConfig: 'snowflake-config', sql: 'SELECT VALUE',
    resultMode: 'chunks', chunkSize: 2, maxRows: 10, retries: 2, errorMode: 'output'
  });
  const sent = [];
  await new Promise((resolve, reject) => {
    node.emit('input', { payload: 'unchanged' }, (value) => sent.push(value), (error) => error ? reject(error) : resolve());
  });
  assert.equal(executeCount, 1);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0][0].payload, [{ VALUE: 'a' }, { VALUE: 'b' }]);
  assert.equal(sent[1][1].redkern.snowflake.chunk.index, 0);
  assert.equal(sent[1][1].redkern.snowflake.chunk.last, false);
  await closeNode(node);
});

test('output mode sends only a catch-shaped error message for invalid SQL', async () => {
  const snowflakeConfig = { settings: { max: 1, startQueueTimeoutMs: 30000 }, ready: Promise.resolve() };
  const node = createQueryNode(snowflakeConfig, {
    id: 'output-error-node', snowflakeConfig: 'snowflake-config', sql: 'SELECT 1; DROP TABLE T', errorMode: 'output'
  });
  const { error, sent } = await deliver(node, { payload: 'original' });
  assert.equal(error, undefined);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], null);
  assert.equal(sent[0][1].error.code, 'SNOWFLAKE_MULTIPLE_STATEMENTS');
  assert.deepEqual(sent[0][1].error.source, {
    id: 'output-error-node', type: 'redkern-snowflake-query', name: '', count: 1
  });
  await closeNode(node);
});

test('catch mode calls done with the coded error and sends no message', async () => {
  const snowflakeConfig = { settings: { max: 1, startQueueTimeoutMs: 30000 }, ready: Promise.resolve() };
  const node = createQueryNode(snowflakeConfig, {
    id: 'catch-error-node', snowflakeConfig: 'snowflake-config', sql: 'SELECT 1; DROP TABLE T', errorMode: 'catch'
  });
  const { error, sent } = await deliver(node, { payload: 'original' });
  assert.equal(error.code, 'SNOWFLAKE_MULTIPLE_STATEMENTS');
  assert.equal(sent.length, 0);
  await closeNode(node);
});

test('legacy empty SQL preserves the original no-results/no-error behavior', async () => {
  const snowflakeConfig = { settings: { max: 1, startQueueTimeoutMs: 30000 }, ready: Promise.resolve() };
  const node = createQueryNode(snowflakeConfig, {
    id: 'legacy-empty-node', snowflakeConfig: 'snowflake-config', allowMsgSql: true, legacyMsgFields: true, errorMode: 'legacy'
  });
  let reported;
  node.error = (message) => { reported = message; };
  const msg = { payload: { original: true }, sqlText: '' };
  const { error, sent } = await deliver(node, msg);
  assert.equal(error, undefined);
  assert.equal(reported, 'No SQL provided in msg.sqlText');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload, null);
  assert.equal(Object.hasOwn(sent[0], 'results'), false);
  assert.equal(Object.hasOwn(sent[0], 'error'), false);
  await closeNode(node);
});

test('legacy SQL failures preserve payload and emit the documented failure fields', async () => {
  const connection = {
    execute(options) {
      process.nextTick(() => options.complete(Object.assign(new Error('SQL compilation error'), { code: '002003' })));
      return undefined;
    }
  };
  const snowflakeConfig = {
    settings: {
      max: 1, startQueueTimeoutMs: 30000, acquireTimeoutMs: 30000,
      statementTimeoutS: 30, cancelGraceS: 1, retries: 0, maxRows: 10000, bigNumbersAs: 'string', queryTag: ''
    },
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => connection,
    release: async () => {}
  };
  const node = createQueryNode(snowflakeConfig, {
    id: 'legacy-sql-error-node', snowflakeConfig: 'snowflake-config', sql: 'SELECT MISSING',
    legacyMsgFields: true, errorMode: 'legacy', retries: 0
  });
  const payload = { keep: 'original' };
  const msg = { payload };
  let reported;
  node.error = (message, errorMsg) => { reported = { message, errorMsg }; };
  const { error, sent } = await deliver(node, msg);
  assert.equal(error, undefined);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload, payload);
  assert.deepEqual(sent[0].results, []);
  assert.equal(sent[0].error, 'SQL compilation error');
  assert.equal(sent[0].snoflakeMeta.success, false);
  assert.equal(sent[0].snoflakeMeta.error, 'SQL compilation error');
  assert.equal(reported.message, 'SQL compilation error');
  assert.equal(reported.errorMsg, sent[0]);
  assert.deepEqual(Object.keys(sent[0].snoflakeTimings).sort(), [
    'endTime', 'poolAcquiredTime', 'poolWaitMs', 'queryEndTime', 'queryExecMs', 'startTime', 'totalMs'
  ].sort());
  await closeNode(node);
});

test('query node cancels an active statement and completes input on close', async () => {
  let cancelCount = 0;
  let releaseCount = 0;
  let stream;
  const statement = {
    getQueryId: () => 'close-query',
    getColumns: () => [{ getName: () => 'VALUE', isNumber: () => false }],
    cancel(callback) {
      cancelCount += 1;
      stream.destroy();
      callback();
    },
    streamRows: () => {
      let emitted = false;
      stream = new Readable({
        objectMode: true,
        read() {
          if (!emitted) {
            emitted = true;
            this.push({ VALUE: 'pending' });
          }
        }
      });
      return stream;
    }
  };
  const connection = {
    execute(options) {
      process.nextTick(() => options.complete(null, statement));
      return statement;
    }
  };
  const snowflakeConfig = {
    settings: {
      max: 1, startQueueTimeoutMs: 30000, acquireTimeoutMs: 30000,
      statementTimeoutS: 300, cancelGraceS: 10, retries: 0, maxRows: 10, bigNumbersAs: 'string'
    },
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => connection,
    release: async () => { releaseCount += 1; }
  };
  const node = createQueryNode(snowflakeConfig, {
    id: 'close-query-node', snowflakeConfig: 'snowflake-config', sql: 'SELECT VALUE', errorMode: 'catch'
  });
  const inputDone = deliver(node, { payload: null });
  for (let attempt = 0; attempt < 20 && snowflakeConfig.activeStatements.size === 0; attempt += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(snowflakeConfig.activeStatements.size, 1);
  await closeNode(node);
  const result = await inputDone;
  assert.equal(result.error.code, 'SNOWFLAKE_CANCELLED');
  assert.equal(result.sent.length, 0);
  assert.equal(cancelCount, 1);
  assert.equal(releaseCount, 1);
  assert.equal(snowflakeConfig.activeStatements.size, 0);
});

test('redacts known credentials echoed in Snowflake error output', async () => {
  const secret = 'private-key-marker';
  const statement = {
    getQueryId: () => 'secret-error-query',
    getColumns: () => [],
    cancel(callback) { callback(); },
    streamRows: () => Readable.from((async function* generateRows() {
      throw new Error(`remote error echoed ${secret}`);
    })())
  };
  const connection = {
    execute(options) {
      process.nextTick(() => options.complete(null, statement));
      return statement;
    }
  };
  const snowflakeConfig = {
    settings: {
      max: 1, startQueueTimeoutMs: 30000, acquireTimeoutMs: 30000,
      statementTimeoutS: 300, cancelGraceS: 10, retries: 0, maxRows: 10, bigNumbersAs: 'string'
    },
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => connection,
    release: async () => {},
    redactText: (text) => String(text).replaceAll(secret, '[REDACTED]')
  };
  const node = createQueryNode(snowflakeConfig, {
    id: 'redaction-query-node', snowflakeConfig: 'snowflake-config', sql: 'SELECT 1', errorMode: 'output'
  });
  const { sent } = await deliver(node, { payload: null });
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1].error.message, 'remote error echoed [REDACTED]');
  assert.equal(JSON.stringify(sent[0]).includes(secret), false);
  await closeNode(node);
});

test('retries a transient submitted SELECT but never retries a submitted INSERT', async () => {
  async function execute(sql) {
    let executeCount = 0;
    const columns = [{ getName: () => 'VALUE', isNumber: () => false }];
    const statement = {
      getQueryId: () => 'retry-query',
      getColumns: () => columns,
      cancel(callback) { callback(); },
      streamRows: () => Readable.from([{ VALUE: 'ok' }])
    };
    const connection = {
      execute(options) {
        executeCount += 1;
        if (executeCount === 1) {
          process.nextTick(() => options.complete(Object.assign(new Error('socket reset'), { code: 'ECONNRESET' })));
          return undefined;
        }
        process.nextTick(() => options.complete(null, statement));
        return statement;
      }
    };
    const snowflakeConfig = {
      settings: {
        max: 1, startQueueTimeoutMs: 30000, acquireTimeoutMs: 30000,
        statementTimeoutS: 300, cancelGraceS: 10, retries: 2, maxRows: 10, bigNumbersAs: 'string'
      },
      ready: Promise.resolve(),
      activeStatements: new Map(),
      acquire: async () => connection,
      release: async () => {}
    };
    const node = createQueryNode(snowflakeConfig, {
      id: `retry-${sql.startsWith('SELECT') ? 'select' : 'insert'}`,
      snowflakeConfig: 'snowflake-config', sql, errorMode: 'catch'
    });
    const result = await deliver(node, { payload: null });
    await closeNode(node);
    return { ...result, executeCount };
  }

  const select = await execute('SELECT VALUE');
  assert.equal(select.error, undefined);
  assert.equal(select.executeCount, 2);
  assert.equal(select.sent[0].payload[0].VALUE, 'ok');

  const insert = await execute('INSERT INTO T VALUES (?)');
  assert.equal(insert.error.code, 'ECONNRESET');
  assert.equal(insert.executeCount, 1);
  assert.equal(insert.sent.length, 0);
});

test('load node stages, copies, maps rows, releases the connection, and removes temp files', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'snowflake-node-load-test-'));
  const sqlStatements = [];
  let releaseCount = 0;
  const connection = {
    execute(options) {
      sqlStatements.push(options.sqlText);
      if (sqlStatements.length === 1) {
        process.nextTick(() => options.complete(Object.assign(new Error('socket reset'), { code: 'ECONNRESET' })));
        return undefined;
      }
      const rows = options.sqlText.startsWith('COPY INTO')
        ? [{ ROWS_LOADED: 1, ERRORS_SEEN: 0, FIRST_ERROR: null }]
        : [];
      const statement = {
        getQueryId: () => `load-query-${sqlStatements.length}`,
        streamRows: () => Readable.from(rows),
        cancel(callback) { callback(); }
      };
      process.nextTick(() => options.complete(null, statement));
      return statement;
    }
  };
  const snowflakeConfig = {
    settings: {
      max: 1, startQueueTimeoutMs: 30000, acquireTimeoutMs: 30000,
      authMethod: 'keypair', loadMode: 'copy', loadFormat: 'ndjson',
      tmpDir, maxLoadBytes: 1000000, statementTimeoutS: 30, retries: 0,
      onError: 'abort_statement', purge: false, loadTimeoutS: 30
    },
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => connection,
    release: async () => { releaseCount += 1; }
  };
  const { RED, registered } = makeNodeRed(snowflakeConfig);
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  const metrics = new Metrics();
  registerLoad(RED, rk, kit, metrics);
  const Load = registered.get('redkern-snowflake-load').constructor;
  const node = new Load({
    id: 'load-node', snowflakeConfig: 'snowflake-config', payloadType: 'msg', payload: 'payload',
    stage: '@TEST_STAGE', mode: 'copy', format: 'ndjson', table: 'TESTDB.PUBLIC.T', errorMode: 'output', retries: 1
  });
  const msg = { payload: [{ id: 1 }] };
  const sent = [];
  try {
    await new Promise((resolve, reject) => {
      node.emit('input', msg, (value) => sent.push(value), (error) => error ? reject(error) : resolve());
    });
    assert.equal(sent.length, 1);
    assert.equal(Array.isArray(sent[0]), false, JSON.stringify(sent[0]));
    assert.equal(sent[0].redkern.snowflake.load.rowsLoaded, 1);
    assert.match(sqlStatements[0], /^PUT 'file:\/\//);
    assert.equal(sqlStatements[0], sqlStatements[1]);
    assert.match(sqlStatements[1], /@TEST_STAGE AUTO_COMPRESS = FALSE OVERWRITE = FALSE$/);
    assert.match(sqlStatements[2], /^COPY INTO TESTDB\.PUBLIC\.T FROM @TEST_STAGE/);
    assert.equal(releaseCount, 2);
    assert.match(metrics.exposition(), /redkern_snowflake_load_rows_total\{node="load-node",mode="copy"\} 1/);
    assert.match(metrics.exposition(), /redkern_snowflake_load_bytes_total\{node="load-node",mode="copy"\} \d+/);
    assert.deepEqual(await readdir(tmpDir), []);
  } finally {
    await closeNode(node);
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('load node rejects compressed files over maxLoadBytes and removes the temp file', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'snowflake-node-load-limit-'));
  let acquired = false;
  const snowflakeConfig = {
    settings: {
      max: 1, startQueueTimeoutMs: 30000, acquireTimeoutMs: 30000,
      authMethod: 'keypair', loadMode: 'copy', loadFormat: 'ndjson',
      tmpDir, maxLoadBytes: 1, statementTimeoutS: 30, retries: 0,
      onError: 'abort_statement', purge: false, loadTimeoutS: 30
    },
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => { acquired = true; throw new Error('should not acquire'); },
    release: async () => {}
  };
  const { RED, registered } = makeNodeRed(snowflakeConfig);
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  const metrics = new Metrics();
  registerLoad(RED, rk, kit, metrics);
  const Load = registered.get('redkern-snowflake-load').constructor;
  const node = new Load({
    id: 'load-limit-node', snowflakeConfig: 'snowflake-config', payloadType: 'msg', payload: 'payload',
    stage: '@TEST_STAGE', mode: 'copy', format: 'ndjson', table: 'TESTDB.PUBLIC.T', errorMode: 'output', maxLoadBytes: ''
  });
  try {
    const { sent } = await deliver(node, { payload: [{ value: 'large enough to exceed gzip limit' }] });
    assert.equal(acquired, false);
    assert.equal(sent.length, 1);
    assert.equal(sent[0][1].error.code, 'SNOWFLAKE_LOAD_TOO_LARGE');
    assert.match(metrics.exposition(), /redkern_snowflake_queries_total\{node="load-limit-node",outcome="error"\} 1/);
    assert.match(metrics.exposition(), /redkern_snowflake_errors_total\{node="load-limit-node",code="SNOWFLAKE_LOAD_TOO_LARGE"\} 1/);
    assert.deepEqual(await readdir(tmpDir), []);
  } finally {
    await closeNode(node);
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('Snowpipe REST uses bearer JWT, idempotent retry IDs, polls history, and cleans temp files', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'snowflake-node-pipe-test-'));
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const sqlStatements = [];
  const connection = {
    execute(options) {
      sqlStatements.push(options.sqlText);
      const statement = { getQueryId: () => `put-query-${sqlStatements.length}`, streamRows: () => Readable.from([]), cancel(callback) { callback(); } };
      process.nextTick(() => options.complete(null, statement));
      return statement;
    }
  };
  const snowflakeConfig = {
    settings: {
      account: 'org-account', username: 'service', authMethod: 'keypair', loadMode: 'snowpipe',
      loadFormat: 'ndjson', tmpDir, maxLoadBytes: 1000000, statementTimeoutS: 30,
      retries: 1, loadTimeoutS: 5, loadPollIntervalMs: 10, acquireTimeoutMs: 30000,
      startQueueTimeoutMs: 30000, onError: 'abort_statement', purge: false, waitForLoad: true
    },
    signingKey: privateKey,
    fingerprint: 'SHA256:test-fingerprint',
    ready: Promise.resolve(),
    activeStatements: new Map(),
    acquire: async () => connection,
    release: async () => {}
  };
  const { RED, registered } = makeNodeRed(snowflakeConfig);
  const rk = kit.init(RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  registerLoad(RED, rk, kit);
  const Load = registered.get('redkern-snowflake-load').constructor;
  const node = new Load({
    id: 'snowpipe-node', snowflakeConfig: 'snowflake-config', payloadType: 'msg', payload: 'payload',
    stage: '@PIPE_STAGE', mode: 'snowpipe', format: 'ndjson', pipe: 'DB.PUBLIC.PIPE',
    waitForLoad: true, loadTimeoutS: 5, retries: 1, errorMode: 'output'
  });
  const originalFetch = globalThis.fetch;
  const requests = [];
  let postedFile;
  let historyStatus = 'LOADED';
  let insertStatus = 200;
  globalThis.fetch = async (url, options = {}) => {
    const request = { url: String(url), options };
    requests.push(request);
    assert.match(options.headers.authorization, /^BEARER eyJ/);
    if (request.url.includes('/insertFiles')) {
      const file = JSON.parse(options.body).files[0];
      postedFile ||= file.path;
      assert.equal(file.path, postedFile);
      if (insertStatus !== 200) return { ok: false, status: insertStatus, json: async () => ({ message: 'not authorized' }) };
      const postAttempt = requests.filter(({ url: item }) => item.includes('/insertFiles')).length;
      if (postAttempt === 1 && historyStatus === 'LOADED') return { ok: false, status: 429, json: async () => ({ message: 'retry' }) };
      return { ok: true, status: 200, json: async () => ({ requestId: new URL(request.url).searchParams.get('requestId'), status: 'success' }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ files: [{ path: postedFile, status: historyStatus, rowsInserted: 1, errorsSeen: historyStatus === 'LOADED' ? 0 : 1 }] })
    };
  };

  try {
    const { sent } = await deliver(node, { payload: [{ id: 1 }] });
    assert.equal(sent.length, 1);
    const result = sent[0].redkern.snowflake.load;
    assert.equal(result.loadStatus, 'LOADED');
    assert.equal(result.rowsLoaded, 1);
    const posts = requests.filter(({ url }) => url.includes('/insertFiles'));
    assert.equal(posts.length, 2);
    assert.equal(new URL(posts[0].url).searchParams.get('requestId'), new URL(posts[1].url).searchParams.get('requestId'));
    assert.equal(sqlStatements.length, 2);
    assert.equal(sqlStatements[0], sqlStatements[1]);
    assert.deepEqual(await readdir(tmpDir), []);
    for (const status of ['LOAD_FAILED', 'PARTIALLY_LOADED']) {
      historyStatus = status;
      requests.length = 0;
      postedFile = undefined;
      const failed = await deliver(node, { payload: [{ id: 2 }] });
      assert.equal(failed.sent[0][0], null);
      assert.equal(failed.sent[0][1].error.code, 'SNOWFLAKE_LOAD_FAILED');
      assert.match(failed.sent[0][1].error.message, new RegExp(status));
      assert.equal(requests.filter(({ url }) => url.includes('/insertFiles')).length, 1);
      assert.deepEqual(await readdir(tmpDir), []);
    }
    insertStatus = 401;
    requests.length = 0;
    postedFile = undefined;
    const denied = await deliver(node, { payload: [{ id: 3 }] });
    assert.equal(denied.sent[0][1].error.code, 'SNOWFLAKE_HTTP_401');
    assert.equal(requests.length, 1);
    assert.deepEqual(await readdir(tmpDir), []);
  } finally {
    globalThis.fetch = originalFetch;
    await closeNode(node);
    await rm(tmpDir, { recursive: true, force: true });
  }
});