'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { acquireWithTimeout, buildConnectionOptions, classifyStartupError, createPool, probePool } = require('../lib/pool');

test('builds bounded zero-min pool options and explicit WIF connection settings', () => {
  let args;
  const config = {
    account: 'org-account', username: 'service', authMethod: 'workloadIdentity',
    max: 4, min: 0, acquireTimeoutMs: 30000, idleTimeoutMs: 60000,
    evictionRunIntervalMs: 30000, arrayBindingThreshold: 100000,
    loginTimeoutS: 30, allowStageBinding: false, sessionParameters: { TIMEZONE: 'UTC' }
  };
  const options = buildConnectionOptions(config);
  assert.equal(options.authenticator, 'WORKLOAD_IDENTITY');
  assert.equal(options.workloadIdentityProvider, 'AWS');
  assert.equal(options.workloadIdentityAwsUseOutboundToken, undefined);
  assert.equal(buildConnectionOptions({ ...config, workloadIdentityProvider: 'GCP', workloadIdentityAwsUseOutboundToken: true }).workloadIdentityProvider, 'GCP');
  assert.equal(buildConnectionOptions({ ...config, workloadIdentityAwsUseOutboundToken: true }).workloadIdentityAwsUseOutboundToken, true);
  assert.equal(buildConnectionOptions({ ...config, authMethod: 'keypair' }).workloadIdentityProvider, undefined);
  assert.equal(options.retryTimeout, 300);
  assert.equal(options.sessionParameters, undefined);
  assert.equal(buildConnectionOptions({ ...config, loginTimeoutS: 900 }).retryTimeout, 900);
  assert.equal(options.privateKey, undefined);
  assert.equal(options.arrayBindingThreshold, Number.MAX_SAFE_INTEGER);
  assert.equal(options.clientSessionKeepAlive, true);
  createPool({ createPool: (...values) => { args = values; return {}; } }, config);
  assert.equal(args[1].min, 0);
  assert.equal(args[1].max, 4);
  assert.equal(args[1].evictionRunIntervalMillis, 30000);
  assert.equal(args[1].testOnBorrow, true);

  const enabledOptions = buildConnectionOptions({ ...config, allowStageBinding: true });
  assert.equal(enabledOptions.arrayBindingThreshold, 100000);
});

test('startup probe always releases its acquired connection', async () => {
  const events = new EventEmitter();
  let released;
  await probePool({
    acquire: async () => ({ isValidAsync: async () => true }),
    release: async (connection) => { released = connection; }
  });
  assert.ok(released);
  await assert.rejects(probePool({
    acquire: async () => { throw Object.assign(new Error('auth denied'), { code: '390100' }); },
    release: async () => {}
  }), { code: '390100' });
  assert.equal(classifyStartupError(Object.assign(new Error('bad key'), { code: '390100' })), 'auth');
  events.removeAllListeners();
});

test('releases a connection acquired after the caller timeout', async () => {
  let releaseCount = 0;
  const connection = {};
  const configNode = {
    acquire: () => new Promise((resolve) => setTimeout(() => resolve(connection), 20)),
    release: async (value) => { assert.equal(value, connection); releaseCount += 1; }
  };
  await assert.rejects(acquireWithTimeout(configNode, 5), { code: 'SNOWFLAKE_POOL_TIMEOUT' });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(releaseCount, 1);
});