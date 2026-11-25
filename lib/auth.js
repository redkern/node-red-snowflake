'use strict';

const { createHash, createPrivateKey, createPublicKey } = require('node:crypto');
const { readFile } = require('node:fs/promises');

class ConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;
  }
}

async function resolvePrivateKey(options) {
  let pem;
  if (options.keySource === 'file') {
    if (!options.privateKeyPath) throw new ConfigError('SNOWFLAKE_KEY_MISSING', 'A private key file path is required');
    pem = await readFile(options.privateKeyPath, 'utf8');
  } else if (options.keySource === 'env') {
    if (!options.privateKeyEnv || !process.env[options.privateKeyEnv]) {
      throw new ConfigError('SNOWFLAKE_KEY_MISSING', `Private key environment variable is missing: ${options.privateKeyEnv || '(unset)'}`);
    }
    pem = process.env[options.privateKeyEnv];
  } else {
    pem = options.privateKey;
  }

  if (!pem) throw new ConfigError('SNOWFLAKE_KEY_MISSING', 'Private key is required for key-pair authentication');

  let privateKey;
  try {
    privateKey = createPrivateKey({ key: pem, passphrase: options.passphrase || undefined });
  } catch (error) {
    if (/unsupported|decoder|bad password|cipherfinal/i.test(error.message)) {
      throw new ConfigError('SNOWFLAKE_KEY_INVALID', 'Private key could not be decrypted or has an unsupported format. Convert it with: openssl pkcs8 -topk8 -inform PEM -outform PEM -in rsa_key.pem -out rsa_key.p8 -nocrypt');
    }
    throw new ConfigError('SNOWFLAKE_KEY_INVALID', `Private key is invalid: ${error.message}`);
  }

  if (privateKey.asymmetricKeyType !== 'rsa' || (privateKey.asymmetricKeyDetails?.modulusLength || 0) < 2048) {
    throw new ConfigError('SNOWFLAKE_KEY_TOO_SMALL', 'Snowflake requires an RSA private key of at least 2048 bits');
  }

  const publicKey = createPublicKey(privateKey);
  const fingerprint = createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('base64').replace(/=+$/, '');
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    fingerprint: `SHA256:${fingerprint}`
  };
}

module.exports = { ConfigError, resolvePrivateKey };