'use strict';

const { createReadStream, createWriteStream } = require('node:fs');
const { chmod, mkdtemp, realpath, rm, stat } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash, createSign } = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createGzip } = require('node:zlib');
const { codedError } = require('./query');

function quoteSql(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function validateIdentifier(value, label, allowTableStage = false) {
  const input = String(value || '').trim();
  const part = '(?:[A-Za-z_][A-Za-z0-9_$]*|"(?:[^"]|"")+")';
  const qualified = new RegExp(`^${part}(?:\\.${part}){0,2}$`);
  const stageRef = allowTableStage && new RegExp(`^@(?:%${part}|${part}(?:\\.${part}){0,2})$`);
  if (!qualified.test(input) && !(stageRef && stageRef.test(input))) {
    throw codedError('SNOWFLAKE_LOAD_IDENTIFIER_INVALID', `${label} must be a simple or qualified Snowflake identifier`);
  }
  return input;
}

function csvCell(value) {
  const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function arrayLines(rows, format) {
  if (!rows.length) return Readable.from([]);
  if (format === 'ndjson') {
    return Readable.from((async function* generate() {
      for (const row of rows) yield `${JSON.stringify(row)}\n`;
    })());
  }
  const keySet = new Set();
  for (const row of rows) {
    if (row && typeof row === 'object' && !Array.isArray(row)) {
      for (const key of Object.keys(row)) keySet.add(key);
    }
  }
  const keys = [...keySet];
  if (!keys.length) throw codedError('SNOWFLAKE_LOAD_DATA_INVALID', 'CSV payload rows must be objects');
  return Readable.from((async function* generate() {
    yield `${keys.map(csvCell).join(',')}\n`;
    for (const row of rows) yield `${keys.map((key) => csvCell(row?.[key])).join(',')}\n`;
  })());
}

function parseFileRoots(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[\n,]/);
  return list.map((item) => String(item).trim()).filter(Boolean);
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function resolveAllowedFile(payload, fileRoots) {
  const roots = parseFileRoots(fileRoots);
  if (!roots.length) {
    throw codedError('SNOWFLAKE_LOAD_FILE_NOT_ALLOWED', 'File input is disabled: configure allowed load file directories on the Snowflake config node');
  }
  if (typeof payload !== 'string' || !path.isAbsolute(payload)) {
    throw codedError('SNOWFLAKE_LOAD_DATA_INVALID', 'File input requires an absolute file path string');
  }
  let resolved;
  try {
    resolved = await realpath(payload);
  } catch (error) {
    throw codedError('SNOWFLAKE_LOAD_FILE_NOT_FOUND', 'Load file was not found or is not readable', error);
  }
  const resolvedRoots = await Promise.all(roots.map(async (root) => {
    if (!path.isAbsolute(root)) return null;
    try { return await realpath(root); } catch { return null; }
  }));
  if (!resolvedRoots.some((root) => root && isInside(root, resolved))) {
    throw codedError('SNOWFLAKE_LOAD_FILE_NOT_ALLOWED', 'Load file is outside the allowed load file directories');
  }
  const sourceStat = await stat(resolved);
  if (!sourceStat.isFile()) throw codedError('SNOWFLAKE_LOAD_DATA_INVALID', 'Payload path must refer to a regular file');
  return resolved;
}

async function createLoadFile(payload, format, tmpDir, nodeId, signal, options = {}) {
  const inputKind = options.inputKind || 'data';
  let source;
  if (inputKind === 'file') {
    source = createReadStream(await resolveAllowedFile(payload, options.fileRoots));
  } else if (Array.isArray(payload)) source = arrayLines(payload, format);
  else if (Buffer.isBuffer(payload)) source = Readable.from([payload]);
  else if (typeof payload === 'string') source = Readable.from([payload]);
  else throw codedError('SNOWFLAKE_LOAD_DATA_INVALID', 'Payload must be an array, string, or Buffer');

  let directory;
  try {
    directory = await mkdtemp(path.join(tmpDir || os.tmpdir(), 'redkern-snowflake-'));
  } catch (error) {
    source.destroy?.();
    throw error;
  }
  const filename = `${String(nodeId).replace(/[^A-Za-z0-9_-]/g, '_')}-${Date.now()}-${randomUUID()}.${format}.gz`;
  const filePath = path.join(directory, filename);
  try {
    await pipeline(source, createGzip(), createWriteStream(filePath, { mode: 0o600 }), { signal });
    await chmod(filePath, 0o600);
    const fileStat = await stat(filePath);
    return { directory, filePath, filename, size: fileStat.size };
  } catch (error) {
    source.destroy?.();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

async function removeLoadFile(file) {
  if (file?.directory) await rm(file.directory, { recursive: true, force: true });
}

async function fileMd5(filePath) {
  const hash = createHash('md5');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

// Mirrors Snowflake's key-pair JWT rules: drop region/cloud/privatelink suffixes from
// account locators, and for global (replication) URLs keep only the part before the first hyphen.
function jwtAccountIdentifier(account) {
  let value = String(account || '').trim();
  if (value.includes('.global')) {
    const hyphen = value.indexOf('-');
    if (hyphen > 0) value = value.slice(0, hyphen);
  } else {
    const dot = value.indexOf('.');
    if (dot > 0) value = value.slice(0, dot);
  }
  return value.toUpperCase();
}

function createSnowflakeJwt(config, privateKey, fingerprint) {
  if (!privateKey || !fingerprint) throw codedError('SNOWFLAKE_AUTH_REQUIRED', 'Snowpipe REST requires key-pair authentication');
  const subject = `${jwtAccountIdentifier(config.account)}.${String(config.username).toUpperCase()}`;
  const issuedAt = Math.floor(Date.now() / 1000);
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'RS256', typ: 'JWT' });
  const payload = encode({ iss: `${subject}.${fingerprint}`, sub: subject, iat: issuedAt, exp: issuedAt + 3600 });
  const unsigned = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  return `${unsigned}.${signer.sign(privateKey).toString('base64url')}`;
}

function buildFileFormat(value, format) {
  const input = String(value || '').trim();
  if (!input) return `FILE_FORMAT = (TYPE = ${format === 'ndjson' ? 'JSON' : 'CSV'} COMPRESSION = GZIP${format === 'csv' ? ` SKIP_HEADER = 1 FIELD_OPTIONALLY_ENCLOSED_BY = '"'` : ''})`;
  if (/^(?:[A-Za-z_][A-Za-z0-9_$]*|"(?:[^"]|"")+")(?:\.(?:[A-Za-z_][A-Za-z0-9_$]*|"(?:[^"]|"")+")){0,2}$/.test(input)) {
    return `FILE_FORMAT = ${input}`;
  }
  let options;
  try { options = JSON.parse(input); } catch {
    throw codedError('SNOWFLAKE_LOAD_FORMAT_INVALID', 'fileFormat must be a named format or a JSON object');
  }
  if (!options || Array.isArray(options) || typeof options !== 'object') {
    throw codedError('SNOWFLAKE_LOAD_FORMAT_INVALID', 'fileFormat JSON must be an object');
  }
  const allowed = format === 'csv'
    ? new Set(['TYPE', 'FIELD_DELIMITER', 'RECORD_DELIMITER', 'FIELD_OPTIONALLY_ENCLOSED_BY', 'SKIP_HEADER', 'EMPTY_FIELD_AS_NULL', 'NULL_IF', 'COMPRESSION'])
    : new Set(['TYPE', 'COMPRESSION', 'STRIP_OUTER_ARRAY', 'ALLOW_DUPLICATE', 'IGNORE_UTF8_ERRORS']);
  const entries = Object.entries(options).map(([key, option]) => {
    const name = key.toUpperCase();
    if (!allowed.has(name)) throw codedError('SNOWFLAKE_LOAD_FORMAT_INVALID', `Unsupported file format option: ${name}`);
    if (typeof option === 'number' && Number.isFinite(option)) return `${name} = ${option}`;
    if (typeof option === 'boolean') return `${name} = ${option ? 'TRUE' : 'FALSE'}`;
    if (Array.isArray(option) && name === 'NULL_IF') return `${name} = (${option.map(quoteSql).join(', ')})`;
    return `${name} = ${quoteSql(option)}`;
  });
  if (!Object.hasOwn(options, 'COMPRESSION')) entries.push('COMPRESSION = GZIP');
  return `FILE_FORMAT = (${entries.join(' ')})`;
}

module.exports = {
  buildFileFormat,
  createLoadFile,
  createSnowflakeJwt,
  jwtAccountIdentifier,
  parseFileRoots,
  quoteSql,
  resolveAllowedFile,
  removeLoadFile,
  validateIdentifier
};