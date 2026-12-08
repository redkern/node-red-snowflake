'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPrivateKey, createPublicKey, verify } = require('node:crypto');
const { mkdtemp, readFile, rm, symlink, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { buildFileFormat, createLoadFile, createSnowflakeJwt, jwtAccountIdentifier, removeLoadFile, validateIdentifier } = require('../lib/load');

test('accepts named and table stages while rejecting SQL fragments', () => {
  assert.equal(validateIdentifier('@MY_STAGE', 'stage', true), '@MY_STAGE');
  assert.equal(validateIdentifier('@%MY_TABLE', 'stage', true), '@%MY_TABLE');
  assert.throws(() => validateIdentifier('@MY_STAGE; DROP TABLE T', 'stage', true), { code: 'SNOWFLAKE_LOAD_IDENTIFIER_INVALID' });
  assert.throws(() => validateIdentifier('DB.T; DELETE FROM T', 'table'), { code: 'SNOWFLAKE_LOAD_IDENTIFIER_INVALID' });
});

test('uses gzip and skips the generated CSV header by default', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'snowflake-load-test-'));
  let file;
  try {
    file = await createLoadFile([{ id: 1, name: 'A, B' }, { id: 2, name: 'C' }], 'csv', tmpDir, 'load-node');
    const contents = gunzipSync(await readFile(file.filePath)).toString();
    assert.equal(contents, 'id,name\n1,"A, B"\n2,C\n');
    assert.match(buildFileFormat('', 'csv'), /SKIP_HEADER = 1/);
    assert.match(buildFileFormat('', 'csv'), /FIELD_OPTIONALLY_ENCLOSED_BY = '"'/);
    assert.match(buildFileFormat('{"TYPE":"CSV","FIELD_OPTIONALLY_ENCLOSED_BY":"\\""}', 'csv'), /FIELD_OPTIONALLY_ENCLOSED_BY = '"'/);
    assert.match(buildFileFormat('', 'ndjson'), /TYPE = JSON/);
  } finally {
    await removeLoadFile(file);
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('accepts long text strings as file content rather than treating them as paths', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'snowflake-load-text-test-'));
  let file;
  try {
    const csvText = `id,value\n1,${'x'.repeat(5000)}\n`;
    file = await createLoadFile(csvText, 'csv', tmpDir, 'load-node');
    assert.equal(gunzipSync(await readFile(file.filePath)).toString(), csvText);
  } finally {
    await removeLoadFile(file);
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('serializes 10000 NDJSON rows through the gzip stream', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'snowflake-load-large-test-'));
  let file;
  try {
    const rows = Array.from({ length: 10000 }, (_, id) => ({ id, value: `row-${id}` }));
    file = await createLoadFile(rows, 'ndjson', tmpDir, 'load-node');
    const lines = gunzipSync(await readFile(file.filePath)).toString().trimEnd().split('\n');
    assert.equal(lines.length, 10000);
    assert.deepEqual(JSON.parse(lines[9999]), { id: 9999, value: 'row-9999' });
  } finally {
    await removeLoadFile(file);
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('creates a verifiable RS256 Snowpipe token with the fingerprint in issuer', () => {
  const pair = require('node:crypto').generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const token = createSnowflakeJwt({ account: 'org-account', username: 'service' }, pair.privateKey, 'SHA256:fingerprint');
  const [header, body, signature] = token.split('.');
  assert.equal(JSON.parse(Buffer.from(header, 'base64url')).alg, 'RS256');
  assert.equal(JSON.parse(Buffer.from(body, 'base64url')).iss, 'ORG-ACCOUNT.SERVICE.SHA256:fingerprint');
  assert.equal(verify('RSA-SHA256', Buffer.from(`${header}.${body}`), createPublicKey(pair.publicKey), Buffer.from(signature, 'base64url')), true);
});
test('never reads a local file when a string payload happens to be an existing path', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'snowflake-load-path-test-'));
  let file;
  try {
    const secretPath = path.join(tmpDir, 'secret.txt');
    await writeFile(secretPath, 'TOP-SECRET');
    file = await createLoadFile(secretPath, 'csv', tmpDir, 'load-node');
    assert.equal(gunzipSync(await readFile(file.filePath)).toString(), secretPath);
  } finally {
    await removeLoadFile(file);
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('file input requires configured roots and rejects paths and symlinks outside them', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'snowflake-load-roots-test-'));
  const allowed = await mkdtemp(path.join(tmpDir, 'allowed-'));
  const outside = await mkdtemp(path.join(tmpDir, 'outside-'));
  let file;
  try {
    const good = path.join(allowed, 'rows.csv');
    const bad = path.join(outside, 'secret.txt');
    const link = path.join(allowed, 'escape.txt');
    await writeFile(good, 'id\n1\n');
    await writeFile(bad, 'TOP-SECRET');
    await symlink(bad, link);

    await assert.rejects(createLoadFile(good, 'csv', tmpDir, 'n', undefined, { inputKind: 'file', fileRoots: '' }), { code: 'SNOWFLAKE_LOAD_FILE_NOT_ALLOWED' });
    await assert.rejects(createLoadFile(bad, 'csv', tmpDir, 'n', undefined, { inputKind: 'file', fileRoots: allowed }), { code: 'SNOWFLAKE_LOAD_FILE_NOT_ALLOWED' });
    await assert.rejects(createLoadFile(link, 'csv', tmpDir, 'n', undefined, { inputKind: 'file', fileRoots: allowed }), { code: 'SNOWFLAKE_LOAD_FILE_NOT_ALLOWED' });
    await assert.rejects(createLoadFile(path.join(allowed, '..', path.basename(outside), 'secret.txt'), 'csv', tmpDir, 'n', undefined, { inputKind: 'file', fileRoots: allowed }), { code: 'SNOWFLAKE_LOAD_FILE_NOT_ALLOWED' });
    await assert.rejects(createLoadFile('relative.csv', 'csv', tmpDir, 'n', undefined, { inputKind: 'file', fileRoots: allowed }), { code: 'SNOWFLAKE_LOAD_DATA_INVALID' });
    await assert.rejects(createLoadFile(allowed, 'csv', tmpDir, 'n', undefined, { inputKind: 'file', fileRoots: allowed }), { code: 'SNOWFLAKE_LOAD_DATA_INVALID' });

    file = await createLoadFile(good, 'csv', tmpDir, 'n', undefined, { inputKind: 'file', fileRoots: `/nonexistent\n${allowed}` });
    assert.equal(gunzipSync(await readFile(file.filePath)).toString(), 'id\n1\n');
  } finally {
    await removeLoadFile(file);
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('derives the JWT account identifier without region, cloud, or global suffixes', () => {
  assert.equal(jwtAccountIdentifier('org-account'), 'ORG-ACCOUNT');
  assert.equal(jwtAccountIdentifier('xy12345.eu-central-1'), 'XY12345');
  assert.equal(jwtAccountIdentifier('xy12345.us-east-2.aws'), 'XY12345');
  assert.equal(jwtAccountIdentifier('xy12345.eu-central-1.privatelink'), 'XY12345');
  assert.equal(jwtAccountIdentifier('myacct-abc123.global'), 'MYACCT');
  const pair = require('node:crypto').generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const token = createSnowflakeJwt({ account: 'xy12345.eu-central-1', username: 'svc' }, pair.privateKey, 'SHA256:fp');
  const body = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
  assert.equal(body.sub, 'XY12345.SVC');
  assert.equal(body.iss, 'XY12345.SVC.SHA256:fp');
  assert.ok(body.exp - body.iat <= 3600);
});
