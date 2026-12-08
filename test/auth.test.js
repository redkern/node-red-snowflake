'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, createPublicKey, generateKeyPairSync } = require('node:crypto');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ConfigError, resolvePrivateKey } = require('../lib/auth');

test('accepts PKCS#1 RSA and returns PKCS#8 with a public-key fingerprint', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const resolved = await resolvePrivateKey({ keySource: 'credentials', privateKey });
  assert.match(resolved.privateKey, /BEGIN PRIVATE KEY/);
  const publicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  assert.equal(resolved.fingerprint, `SHA256:${createHash('sha256').update(publicKey).digest('base64')}`);
});

test('rejects missing and non-RSA keys with stable config codes', async () => {
  await assert.rejects(resolvePrivateKey({ keySource: 'credentials' }), { code: 'SNOWFLAKE_KEY_MISSING' });
  await assert.rejects(resolvePrivateKey({ keySource: 'credentials', privateKey: 'not a key' }), ConfigError);
});

test('rejects RSA keys shorter than the Snowflake 2048-bit minimum', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 1024,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  await assert.rejects(resolvePrivateKey({ keySource: 'credentials', privateKey }), { code: 'SNOWFLAKE_KEY_TOO_SMALL' });
});

test('decrypts credential keys with the passphrase and rejects a wrong passphrase', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'correct horse' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const resolved = await resolvePrivateKey({ keySource: 'credentials', privateKey, passphrase: 'correct horse' });
  assert.match(resolved.privateKey, /BEGIN PRIVATE KEY/);
  await assert.rejects(resolvePrivateKey({ keySource: 'credentials', privateKey, passphrase: 'wrong passphrase' }), {
    code: 'SNOWFLAKE_KEY_INVALID'
  });
});

test('reads private keys from a mounted file and a named environment variable', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' }
  });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'snowflake-auth-test-'));
  const filePath = path.join(directory, 'key.p8');
  const original = process.env.SNOWFLAKE_TEST_PRIVATE_KEY_SOURCE;
  try {
    await writeFile(filePath, privateKey, { mode: 0o600 });
    const fromFile = await resolvePrivateKey({ keySource: 'file', privateKeyPath: filePath });
    assert.match(fromFile.fingerprint, /^SHA256:/);
    process.env.SNOWFLAKE_TEST_PRIVATE_KEY_SOURCE = privateKey;
    const fromEnv = await resolvePrivateKey({ keySource: 'env', privateKeyEnv: 'SNOWFLAKE_TEST_PRIVATE_KEY_SOURCE' });
    assert.equal(fromEnv.fingerprint, fromFile.fingerprint);
  } finally {
    if (original === undefined) delete process.env.SNOWFLAKE_TEST_PRIVATE_KEY_SOURCE;
    else process.env.SNOWFLAKE_TEST_PRIVATE_KEY_SOURCE = original;
    await rm(directory, { recursive: true, force: true });
  }
});