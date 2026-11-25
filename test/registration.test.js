'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const register = require('../index');

test('registers config, query, and load node types with Node-RED', () => {
  const registered = new Map();
  const routes = new Map();
  const RED = {
    settings: { adminAuth: {} },
    events: new EventEmitter(),
    log: { error() {}, warn() {}, info() {}, debug() {} },
    auth: { needsPermission(permission) { return (request, response, next) => next(); } },
    httpAdmin: { post(path, middleware, handler) { routes.set(path, { middleware, handler }); } },
    nodes: {
      registerType(name, constructor, options) { registered.set(name, { constructor, options }); },
      getNode() { return undefined; }
    }
  };
  register(RED);
  assert.deepEqual([...registered.keys()].sort(), [
    'redkern-snowflake-config',
    'redkern-snowflake-load',
    'redkern-snowflake-query'
  ]);
  assert.deepEqual(Object.keys(registered.get('redkern-snowflake-config').options.credentials), ['privateKey', 'passphrase']);
  assert.ok(routes.has('/redkern/snowflake/test'));
});