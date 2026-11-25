'use strict';

function stripComments(sql) {
  let result = '';
  let state = 'normal';
  let dollarDelimiter = '';
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index];
    const next = sql[index + 1];
    if (state === 'dollar') {
      if (sql.startsWith(dollarDelimiter, index)) {
        result += dollarDelimiter;
        index += dollarDelimiter.length - 1;
        state = 'normal';
      } else {
        result += char;
      }
      continue;
    }
    if (state === 'line') {
      if (char === '\n') {
        result += '\n';
        state = 'normal';
      } else {
        result += ' ';
      }
      continue;
    }
    if (state === 'block') {
      if (char === '*' && next === '/') {
        result += '  ';
        index += 1;
        state = 'normal';
      } else {
        result += char === '\n' ? '\n' : ' ';
      }
      continue;
    }
    if (state === 'single' || state === 'double') {
      result += char;
      if (char === (state === 'single' ? "'" : '"')) {
        if (next === char) {
          result += next;
          index += 1;
        } else {
          state = 'normal';
        }
      } else if (char === '\\' && next) {
        result += next;
        index += 1;
      }
      continue;
    }
    if (char === '-' && next === '-') {
      result += '  ';
      index += 1;
      state = 'line';
    } else if (char === '/' && next === '*') {
      result += '  ';
      index += 1;
      state = 'block';
    } else if (char === "'") {
      result += char;
      state = 'single';
    } else if (char === '"') {
      result += char;
      state = 'double';
    } else {
      const delimiter = dollarQuoteAt(sql, index);
      if (delimiter) {
        result += delimiter;
        index += delimiter.length - 1;
        dollarDelimiter = delimiter;
        state = 'dollar';
        continue;
      }
      result += char;
    }
  }
  return result;
}

function isSingleStatement(sql) {
  const withoutComments = stripComments(sql);
  let quote = null;
  for (let index = 0; index < withoutComments.length; index += 1) {
    const char = withoutComments[index];
    if (quote) {
      if (char === quote) {
        if (withoutComments[index + 1] === quote) index += 1;
        else quote = null;
      } else if (char === '\\') {
        index += 1;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
    } else {
      const delimiter = dollarQuoteAt(withoutComments, index);
      if (delimiter) {
        const end = withoutComments.indexOf(delimiter, index + delimiter.length);
        if (end === -1) return false;
        index = end + delimiter.length - 1;
      } else if (char === ';' && withoutComments.slice(index + 1).trim()) {
        return false;
      }
    }
  }
  return true;
}

function dollarQuoteAt(sql, index) {
  if (sql[index] !== '$') return '';
  return /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(index))?.[0] || '';
}

function firstKeyword(sql) {
  return stripComments(sql).trimStart().match(/^([A-Za-z]+)/)?.[1]?.toUpperCase() || '';
}

function isRetryableRead(sql) {
  return new Set(['SELECT', 'SHOW', 'DESCRIBE', 'DESC', 'EXPLAIN']).has(firstKeyword(sql));
}

function normalizeAccount(account) {
  return String(account || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/$/, '')
    .replace(/\.snowflakecomputing\.com\.?$/i, '');
}

const RESERVED_SESSION_PARAMETERS = new Map([
  ['MULTI_STATEMENT_COUNT', 'is fixed at 1 by the palette'],
  ['STATEMENT_TIMEOUT_IN_SECONDS', 'use the statement timeout setting'],
  ['QUERY_TAG', 'use the query tag setting']
]);

function normalizeSessionParameters(input) {
  const value = typeof input === 'string' ? JSON.parse(input || '{}') : (input ?? {});
  if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('sessionParameters must be a JSON object');
  const result = {};
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = String(rawKey).trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(key)) throw new Error(`Invalid session parameter name: ${rawKey}`);
    if (RESERVED_SESSION_PARAMETERS.has(key)) throw new Error(`Session parameter ${key} cannot be set here: ${RESERVED_SESSION_PARAMETERS.get(key)}`);
    if (!['string', 'number', 'boolean'].includes(typeof rawValue) || (typeof rawValue === 'number' && !Number.isFinite(rawValue))) {
      throw new Error(`Session parameter ${key} must be a string, finite number, or boolean`);
    }
    result[key] = rawValue;
  }
  return result;
}

module.exports = { firstKeyword, normalizeSessionParameters, isRetryableRead, isSingleStatement, normalizeAccount, stripComments };