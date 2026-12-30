'use strict';

const kit = require('@redkern/node-red-kit');
const snowflake = require('snowflake-sdk');
const { Metrics } = require('./lib/metrics');
const { createEditorTestConfig, runConnectionTest } = require('./lib/connection-test');
const registerConfig = require('./nodes/config');
const registerQuery = require('./nodes/query');
const registerLoad = require('./nodes/load');

const metrics = new Metrics();
const contentType = 'text/plain; version=0.0.4; charset=utf-8';
let driverConfigured = false;

module.exports = function register(RED) {
  const rk = kit.init(RED, {
    domain: 'snowflake',
    settingsType: 'redkern-snowflake-config',
    secrets: { metrics: { required: false } },
    metrics: { contentType, metrics: () => metrics.exposition() },
    internalServer: {
      port: 9553,
      routes: [{
        method: 'GET',
        path: '/metrics',
        auth: 'local',
        handler: async (request, response) => {
          const configuredToken = kit.readEnv('REDKERN_SNOWFLAKE_METRICS_TOKEN') ||
            kit.readSettings(RED, 'redkern-snowflake-config', { metricsToken: {} }).metricsToken;
          if (typeof configuredToken !== 'string' || !configuredToken) {
            throw new kit.PublicError(403, 'Internal metrics token is not configured', { code: 'METRICS_TOKEN_REQUIRED' });
          }
          const suppliedToken = kit.extractToken({ headers: request.headers });
          if (!kit.secureCompare(configuredToken, suppliedToken)) {
            throw new kit.PublicError(401, 'Unauthorized', { code: 'UNAUTHORIZED' });
          }
          return response.text(metrics.exposition(), contentType);
        }
      }]
    }
  });

  if (!rk.enabled) {
    RED.log?.warn?.(`${rk.names.logPrefix} palette disabled: ${rk.disabledReason?.message || 'invalid palette settings'}`);
    return;
  }

  if (!driverConfigured) {
    const log = (level) => (message) => RED.log?.[level]?.(`${rk.names.logPrefix} ${message}`);
    snowflake.configure({
      logLevel: 'WARN',
      disableOCSPChecks: false,
      customLogger: {
        error: log('error'),
        warn: log('warn'),
        info: log('info'),
        debug: log('debug'),
        trace: log('debug')
      }
    });
    driverConfigured = true;
  }

  const testRoute = rk.createRouteRegistry({
    method: 'POST',
    path: '/test',
    permission: rk.names.permWrite,
    handler: async (request, response, entries) => {
      if (Object.hasOwn(request.body || {}, 'config')) {
        const testConfig = await createEditorTestConfig(entries.get(request.body?.configId), request.body);
        response.json(await runConnectionTest(snowflake, testConfig));
        return;
      }
      const configNode = entries.get(request.body?.configId);
      if (!configNode) throw new kit.PublicError(404, 'Snowflake config node was not found', { code: 'SNOWFLAKE_CONFIG_NOT_FOUND' });
      if (!configNode.connectionOptions) throw new kit.PublicError(409, 'Snowflake config is not ready', { code: 'SNOWFLAKE_CONFIG_NOT_READY' });
      response.json(await runConnectionTest(snowflake, configNode));
    }
  });

  registerConfig(RED, rk, snowflake, metrics, testRoute);
  registerQuery(RED, rk, kit, metrics);
  registerLoad(RED, rk, kit, metrics);
};