'use strict';

// Live Snowflake acceptance spike for docs/release-checklist.md "Snowflake account gates".
// Runs the real palette nodes (config/query/load) against a Snowflake test account.
// Skipped unless SNOWFLAKE_TEST_* variables are set. See docs/live-spike.md for setup.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { generateKeyPairSync } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const snowflake = require('snowflake-sdk');
const kit = require('@redkern/node-red-kit');
const registerConfig = require('../../nodes/config');
const registerQuery = require('../../nodes/query');
const registerLoad = require('../../nodes/load');
const { Metrics } = require('../../lib/metrics');
const { runConnectionTest } = require('../../lib/connection-test');

const env = process.env;
const privateKey = env.SNOWFLAKE_TEST_PRIVATE_KEY || (env.SNOWFLAKE_TEST_PRIVATE_KEY_PATH ? readFileSync(env.SNOWFLAKE_TEST_PRIVATE_KEY_PATH, 'utf8') : '');
const base = ['SNOWFLAKE_TEST_ACCOUNT', 'SNOWFLAKE_TEST_USER', 'SNOWFLAKE_TEST_WAREHOUSE', 'SNOWFLAKE_TEST_DATABASE', 'SNOWFLAKE_TEST_SCHEMA'];
const enabled = base.every((name) => env[name]) && Boolean(privateKey);
const skip = !enabled && 'Snowflake spike credentials are not configured (see docs/live-spike.md)';
const stage = env.SNOWFLAKE_TEST_STAGE || 'SPIKE_STAGE';
const jsonTable = env.SNOWFLAKE_TEST_JSON_TABLE || 'SPIKE_JSON';
const csvTable = env.SNOWFLAKE_TEST_CSV_TABLE || 'SPIKE_CSV';
const pipe = env.SNOWFLAKE_TEST_PIPE || '';
const runId = `spike_${Date.now()}`;
snowflake.configure({ logLevel: 'ERROR' });

function sdkVersion() {
  try {
    return JSON.parse(readFileSync(path.join(path.dirname(require.resolve('snowflake-sdk')), '..', 'package.json'), 'utf8')).version;
  } catch {
    return 'unknown';
  }
}
const report = { runId, startedAt: new Date().toISOString(), node: process.version, sdk: sdkVersion(), results: {} };

function record(name, data) {
  report.results[name] = { ...(report.results[name] || {}), ...data };
}

test.after(() => {
  report.finishedAt = new Date().toISOString();
  if (env.SNOWFLAKE_SPIKE_REPORT) writeFileSync(env.SNOWFLAKE_SPIKE_REPORT, `${JSON.stringify(report, null, 2)}\n`);
});

function makeNodeRed(getConfig) {
  const registered = new Map();
  function RuntimeNode() {}
  RuntimeNode.prototype = Object.create(EventEmitter.prototype);
  const logs = [];
  const RED = {
    settings: {},
    log: { error: (m) => logs.push(['error', String(m)]), warn: (m) => logs.push(['warn', String(m)]), info() {}, debug() {} },
    nodes: {
      createNode(node, config) {
        Object.setPrototypeOf(node, RuntimeNode.prototype);
        EventEmitter.call(node);
        node.id = config.id;
        node.type = config.type;
        node.name = config.name || '';
        node.z = 'spike-flow';
        node.credentials = config.credentials || {};
        node.status = () => {};
        node.error = (m) => logs.push(['node.error', String(m)]);
      },
      registerType(name, constructor, options) { registered.set(name, { constructor, options }); },
      getNode(id) { return id === 'spike-config' ? getConfig() : (id === 'spike-flow' ? { label: 'spike' } : undefined); }
    },
    util: { evaluateNodeProperty(value, type, _node, msg) { return type === 'msg' ? msg[value] : value; } }
  };
  return { RED, registered, logs };
}

function ready(rt, ms = Number(env.SNOWFLAKE_TEST_READY_TIMEOUT_MS) || 120000) {
  // kit keeps retrying transient startup failures; bound the wait so a network problem fails the test.
  return kit.withTimeout(rt.configNode.ready, ms, { code: 'SPIKE_READY_TIMEOUT' });
}

function close(node) {
  return new Promise((resolve, reject) => node.emit('close', false, (error) => error ? reject(error) : resolve()));
}

function deliver(node, msg) {
  const sent = [];
  return new Promise((resolve) => node.emit('input', msg, (value) => sent.push(value), (error) => resolve({ error, sent })));
}

function createRuntime(overrides = {}) {
  let configNode;
  const harness = makeNodeRed(() => configNode);
  const rk = kit.init(harness.RED, { domain: 'snowflake', settingsType: 'redkern-snowflake-config' });
  const metrics = new Metrics();
  registerConfig(harness.RED, rk, snowflake, metrics);
  registerQuery(harness.RED, rk, kit, metrics);
  registerLoad(harness.RED, rk, kit, metrics);
  const Config = harness.registered.get('redkern-snowflake-config').constructor;
  configNode = new Config({
    id: 'spike-config', type: 'redkern-snowflake-config', name: 'spike',
    account: env.SNOWFLAKE_TEST_ACCOUNT, username: env.SNOWFLAKE_TEST_USER,
    role: env.SNOWFLAKE_TEST_ROLE || '', warehouse: env.SNOWFLAKE_TEST_WAREHOUSE,
    database: env.SNOWFLAKE_TEST_DATABASE, schema: env.SNOWFLAKE_TEST_SCHEMA,
    authMethod: 'keypair', keySource: 'credentials', queryTag: `redkern-spike:${runId}`,
    min: 0, max: 4, loginTimeoutS: 60, tmpDir: os.tmpdir(),
    credentials: { privateKey: overrides.privateKey || privateKey, passphrase: env.SNOWFLAKE_TEST_PRIVATE_KEY_PASSPHRASE || '' },
    ...overrides.config
  });
  const node = (type, config) => {
    const Ctor = harness.registered.get(type).constructor;
    return new Ctor({ id: `${type}-${Math.random().toString(36).slice(2, 8)}`, type, snowflakeConfig: 'spike-config', errorMode: 'output', ...config });
  };
  return { ...harness, metrics, configNode, node };
}

async function raw(configNode, sqlText, binds = [], parameters = {}) {
  const connection = await configNode.acquire();
  try {
    return await new Promise((resolve, reject) => {
      connection.execute({
        sqlText, binds, parameters: { MULTI_STATEMENT_COUNT: 1, ...parameters },
        complete: (error, statement, rows) => error ? reject(Object.assign(error, { queryId: statement?.getQueryId?.() })) : resolve({ rows: rows || [], queryId: statement.getQueryId() })
      });
    });
  } finally {
    await configNode.release(connection);
  }
}

async function history(configNode, queryId, attempts = 15) {
  for (let i = 0; i < attempts; i += 1) {
    const { rows } = await raw(configNode,
      'SELECT QUERY_TAG, EXECUTION_STATUS, ERROR_CODE, ERROR_MESSAGE FROM TABLE(INFORMATION_SCHEMA.QUERY_HISTORY_BY_USER(RESULT_LIMIT => 1000)) WHERE QUERY_ID = ?',
      [queryId]);
    if (rows[0] && rows[0].EXECUTION_STATUS !== 'RUNNING') return rows[0];
    await kit.sleep(2000);
  }
  return null;
}

test('SPIKE-1 key-pair login, connection test, and fingerprint against DESC USER', { skip }, async (t) => {
  const rt = createRuntime();
  try {
    await ready(rt);
    const identity = await runConnectionTest(snowflake, rt.configNode);
    assert.equal(identity.success, true);
    record('login', { identity, fingerprint: rt.configNode.fingerprint, retryTimeout: rt.configNode.connectionOptions.retryTimeout });
    try {
      const { rows } = await raw(rt.configNode, `DESC USER IDENTIFIER('${env.SNOWFLAKE_TEST_USER.replace(/'/g, "''")}')`);
      const props = Object.fromEntries(rows.map((r) => [r.property, r.value]));
      const fps = [props.RSA_PUBLIC_KEY_FP, props.RSA_PUBLIC_KEY_2_FP].filter((v) => v && v !== 'null');
      record('login', { describeUserFingerprints: fps, fingerprintMatches: fps.includes(rt.configNode.fingerprint) });
      assert.ok(fps.includes(rt.configNode.fingerprint), `fingerprint ${rt.configNode.fingerprint} not in ${fps.join(', ')}`);
    } catch (error) {
      if (/insufficient privileges|does not exist or not authorized/i.test(error.message)) {
        t.diagnostic(`DESC USER not permitted for this role; compare manually: ${rt.configNode.fingerprint}`);
        record('login', { describeUserSkipped: error.message });
      } else throw error;
    }
  } finally {
    await close(rt.configNode);
  }
});

test('SPIKE-2 per-statement QUERY_TAG, STATEMENT_TIMEOUT_IN_SECONDS, sessionParameters, MULTI_STATEMENT_COUNT', { skip }, async () => {
  const rt = createRuntime({ config: { sessionParameters: '{"TIMEZONE":"Pacific/Honolulu"}' } });
  try {
    await ready(rt);
    const q = rt.node('redkern-snowflake-query', { name: 'tagcheck', sql: 'SELECT DATE_PART(TZH, CURRENT_TIMESTAMP()) AS TZH, CURRENT_TIMESTAMP() AS TS' });
    const { sent } = await deliver(q, { payload: null });
    const out = sent[0][0] || sent[0];
    assert.ok(out?.redkern?.snowflake?.queryId, JSON.stringify(sent));
    const tzh = Number(out.payload[0].TZH);
    const h = await history(rt.configNode, out.redkern.snowflake.queryId);
    record('statementParameters', { tzh, queryTag: h?.QUERY_TAG, timestamp: out.payload[0].TS });
    assert.equal(tzh, -10, 'sessionParameters TIMEZONE was not applied per statement');
    assert.match(h?.QUERY_TAG || '', new RegExp(`^redkern-spike:${runId};flow=spike;node=tagcheck$`));

    let multiError;
    try { await raw(rt.configNode, 'SELECT 1; SELECT 2'); } catch (error) { multiError = error; }
    record('statementParameters', { multiStatementRejected: Boolean(multiError), multiStatementError: multiError?.message });
    assert.ok(multiError, 'server accepted two statements with MULTI_STATEMENT_COUNT=1');

    const slow = rt.node('redkern-snowflake-query', { name: 'timeout', sql: "SELECT SYSTEM$WAIT(20, 'SECONDS')", statementTimeoutS: 3, cancelGraceS: 10, retries: 0 });
    const started = Date.now();
    const timed = await deliver(slow, { payload: null });
    const elapsed = Date.now() - started;
    const err = timed.sent[0]?.[1]?.error;
    record('statementParameters', { serverTimeoutMs: elapsed, serverTimeoutError: err });
    assert.ok(err, 'statement did not fail on timeout');
    assert.ok(elapsed < 12000, `server-side timeout took ${elapsed} ms; client grace path was used`);
    assert.doesNotMatch(err.code, /SNOWFLAKE_STATEMENT_TIMEOUT/, 'client timer fired before the server statement timeout');
    await close(q); await close(slow);
  } finally {
    await close(rt.configNode);
  }
});

test('SPIKE-3 explicit cancellation on redeploy cancels the running statement', { skip }, async () => {
  const rt = createRuntime();
  try {
    await ready(rt);
    const q = rt.node('redkern-snowflake-query', { name: 'cancel', sql: "SELECT SYSTEM$WAIT(60, 'SECONDS')", retries: 0 });
    const pending = deliver(q, { payload: null });
    let queryId;
    for (let i = 0; i < 40 && !queryId; i += 1) {
      await kit.sleep(250);
      for (const statement of rt.configNode.activeStatements.keys()) queryId = statement.getQueryId?.() || queryId;
    }
    assert.ok(queryId, 'no running statement observed');
    const started = Date.now();
    await close(q);
    await Promise.race([pending, kit.sleep(15000)]);
    const h = await history(rt.configNode, queryId);
    record('cancel', { queryId, closeMs: Date.now() - started, history: h });
    assert.ok(h, 'query still RUNNING after node close');
    assert.notEqual(h.EXECUTION_STATUS, 'SUCCESS');
  } finally {
    await close(rt.configNode);
  }
});

test('SPIKE-4 type conversion and array binds', { skip }, async () => {
  const rt = createRuntime();
  try {
    await ready(rt);
    const q = rt.node('redkern-snowflake-query', {
      sql: "SELECT 12345678901234567890::NUMBER(38,0) AS BIG, 42::NUMBER AS SMALL, 1.25::NUMBER(10,2) AS DEC, '2026-01-02'::DATE AS D, '2026-01-02 03:04:05'::TIMESTAMP_NTZ AS NTZ, '2026-01-02 03:04:05 +02:00'::TIMESTAMP_TZ AS TZ, PARSE_JSON('{\"a\":1}') AS V, NULL AS N"
    });
    const { sent } = await deliver(q, { payload: null });
    const row = (sent[0][0] || sent[0]).payload[0];
    record('types', { row });
    assert.equal(row.BIG, '12345678901234567890');
    assert.equal(row.SMALL, 42);
    assert.equal(row.DEC, 1.25);
    assert.equal(row.N, null);

    const ins = rt.node('redkern-snowflake-query', { sql: `INSERT INTO ${csvTable} (ID, NAME) VALUES (?, ?)`, bindsType: 'msg', binds: 'binds', retries: 0 });
    const bound = await deliver(ins, { binds: [[1, `${runId}-a`], [2, `${runId}-b`], [3, `${runId}-c`]] });
    const ok = bound.sent[0]?.[0];
    record('arrayBinds', { result: ok?.payload, error: bound.sent[0]?.[1]?.error });
    assert.ok(ok, JSON.stringify(bound.sent));
    const { rows } = await raw(rt.configNode, `SELECT COUNT(*) AS C FROM ${csvTable} WHERE NAME LIKE ?`, [`${runId}-%`]);
    assert.equal(Number(rows[0].C), 3);
    await close(q); await close(ins);
  } finally {
    await close(rt.configNode);
  }
});

test('SPIKE-5 PUT + COPY for NDJSON and CSV, COPY idempotency, cleanup on failure', { skip }, async () => {
  const rt = createRuntime();
  try {
    await ready(rt);
    const ndjson = rt.node('redkern-snowflake-load', { name: 'ndjson', stage: `@${stage}`, mode: 'copy', format: 'ndjson', table: jsonTable, retries: 0 });
    const a = await deliver(ndjson, { payload: [{ run: runId, i: 1 }, { run: runId, i: 2 }] });
    record('copyNdjson', { load: a.sent[0]?.redkern?.snowflake?.load, error: a.sent[0]?.[1]?.error });
    assert.equal(a.sent[0]?.redkern?.snowflake?.load?.rowsLoaded, 2, JSON.stringify(a.sent));

    const csv = rt.node('redkern-snowflake-load', { name: 'csv', stage: `@${stage}`, mode: 'copy', format: 'csv', table: csvTable, retries: 0 });
    const b = await deliver(csv, { payload: [{ ID: 10, NAME: `${runId}-csv, with comma` }] });
    record('copyCsv', { load: b.sent[0]?.redkern?.snowflake?.load, error: b.sent[0]?.[1]?.error });
    assert.equal(b.sent[0]?.redkern?.snowflake?.load?.rowsLoaded, 1, JSON.stringify(b.sent));

    const { rows: files } = await raw(rt.configNode, `LIST @${stage} PATTERN = '.*ndjson.*'`);
    const latest = files.map((f) => f.name).sort().pop();
    const filename = latest.split('/').pop();
    const { rows: again } = await raw(rt.configNode, `COPY INTO ${jsonTable} FROM @${stage} FILES = ('${filename}') FILE_FORMAT = (TYPE = JSON COMPRESSION = GZIP)`);
    record('copyIdempotency', { filename, secondCopy: again });
    assert.ok(again.length === 0 || again.every((r) => Number(r.rows_loaded || 0) === 0 || r.status === 'LOAD_SKIPPED'), JSON.stringify(again));

    const bad = rt.node('redkern-snowflake-load', { name: 'bad', stage: `@${stage}`, mode: 'copy', format: 'ndjson', table: 'SPIKE_TABLE_DOES_NOT_EXIST', retries: 0 });
    const tmpBefore = (await require('node:fs/promises').readdir(os.tmpdir())).filter((f) => f.startsWith('redkern-snowflake-')).length;
    const c = await deliver(bad, { payload: [{ x: 1 }] });
    const tmpAfter = (await require('node:fs/promises').readdir(os.tmpdir())).filter((f) => f.startsWith('redkern-snowflake-')).length;
    record('copyFailure', { error: c.sent[0]?.[1]?.error, tmpBefore, tmpAfter });
    assert.ok(c.sent[0]?.[1]?.error);
    assert.equal(tmpAfter, tmpBefore, 'temporary load directory was not removed after failure');
    await close(ndjson); await close(csv); await close(bad);
  } finally {
    await close(rt.configNode);
  }
});

test('SPIKE-6 Snowpipe REST insertFiles and loadHistoryScan with each account format', { skip: skip || (!pipe && 'SNOWFLAKE_TEST_PIPE is not set') }, async () => {
  const accounts = [env.SNOWFLAKE_TEST_ACCOUNT, env.SNOWFLAKE_TEST_ACCOUNT_ALT].filter(Boolean);
  for (const account of accounts) {
    const rt = createRuntime({ config: { account } });
    try {
      await ready(rt);
      const load = rt.node('redkern-snowflake-load', { name: 'pipe', stage: `@${stage}`, mode: 'snowpipe', format: 'ndjson', pipe, waitForLoad: true, loadTimeoutS: 300, retries: 1 });
      const r = await deliver(load, { payload: [{ run: runId, via: 'snowpipe', account }] });
      const result = r.sent[0]?.redkern?.snowflake?.load;
      record(`snowpipe:${account}`, { result, error: r.sent[0]?.[1]?.error });
      assert.equal(result?.loadStatus, 'LOADED', JSON.stringify(r.sent));
      await close(load);
    } finally {
      await close(rt.configNode);
    }
  }
});

test('SPIKE-7 wrong key fails as auth without leaking key material', { skip }, async () => {
  const { privateKey: wrongKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const rt = createRuntime({ privateKey: wrongKey, config: { acquireTimeoutMs: 60000 } });
  let error;
  try {
    await ready(rt);
    await rt.configNode.acquire();
  } catch (e) { error = e; }
  const body = wrongKey.split('\n')[1];
  const text = `${error?.message} ${rt.logs.map((l) => l[1]).join(' ')}`;
  record('authFailure', { code: error?.code, message: error?.message, classified: require('../../lib/pool').classifyStartupError(error) });
  try {
    assert.ok(error, 'login with an unregistered key succeeded');
    assert.equal(require('../../lib/pool').classifyStartupError(error), 'auth');
    assert.equal(text.includes(body), false, 'private key material appeared in error or logs');
  } finally {
    await close(rt.configNode).catch(() => {});
  }
});

test('SPIKE-8 rotated second key logs in', { skip: skip || ((!env.SNOWFLAKE_TEST_PRIVATE_KEY_2_PATH) && 'SNOWFLAKE_TEST_PRIVATE_KEY_2_PATH is not set') }, async () => {
  const rt = createRuntime({ privateKey: readFileSync(env.SNOWFLAKE_TEST_PRIVATE_KEY_2_PATH, 'utf8') });
  try {
    await ready(rt);
    const identity = await runConnectionTest(snowflake, rt.configNode);
    record('rotation', { identity, fingerprint: rt.configNode.fingerprint });
    assert.equal(identity.success, true);
  } finally {
    await close(rt.configNode);
  }
});

test('SPIKE-9 long-idle pooled connection is usable after idle period', { skip: skip || (!env.SNOWFLAKE_TEST_IDLE_SECONDS && 'SNOWFLAKE_TEST_IDLE_SECONDS is not set'), timeout: 3 * 3600 * 1000 }, async () => {
  const idleS = Number(env.SNOWFLAKE_TEST_IDLE_SECONDS);
  const rt = createRuntime({ config: { idleTimeoutMs: (idleS + 600) * 1000, min: 1 } });
  try {
    await ready(rt);
    await raw(rt.configNode, 'SELECT 1');
    await kit.sleep(idleS * 1000);
    const { rows } = await raw(rt.configNode, 'SELECT 1 AS ONE');
    record('longIdle', { idleS, ok: Number(rows[0].ONE) === 1 });
    assert.equal(Number(rows[0].ONE), 1);
  } finally {
    await close(rt.configNode);
  }
});

test('SPIKE-10 load file input respects allowed directories against a real stage', { skip }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'spike-allowed-'));
  const file = path.join(dir, 'rows.ndjson');
  writeFileSync(file, `${JSON.stringify({ run: runId, via: 'file' })}\n`);
  const rt = createRuntime({ config: { loadFileRoots: dir } });
  try {
    await ready(rt);
    const load = rt.node('redkern-snowflake-load', { name: 'file', stage: `@${stage}`, mode: 'copy', format: 'ndjson', table: jsonTable, inputKind: 'file', retries: 0 });
    const ok = await deliver(load, { payload: file });
    const denied = await deliver(load, { payload: '/etc/hosts' });
    record('fileInput', { ok: ok.sent[0]?.redkern?.snowflake?.load, denied: denied.sent[0]?.[1]?.error });
    assert.equal(ok.sent[0]?.redkern?.snowflake?.load?.rowsLoaded, 1, JSON.stringify(ok.sent));
    assert.equal(denied.sent[0]?.[1]?.error?.code, 'SNOWFLAKE_LOAD_FILE_NOT_ALLOWED');
    await close(load);
  } finally {
    await close(rt.configNode);
    await rm(dir, { recursive: true, force: true });
  }
});
