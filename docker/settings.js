'use strict';

const { readFileSync } = require('node:fs');

const secret = (name) => {
  const value = readFileSync(`/run/secrets/${name}`, 'utf8').trim();
  if (!value) throw new Error(`Required Docker secret is empty: ${name}`);
  return value;
};

process.env.REDKERN_PROM_METRICS_TOKEN = secret('prometheus_metrics_token');
process.env.REDKERN_SNOWFLAKE_METRICS_TOKEN = secret('snowflake_metrics_token');

module.exports = {
  uiHost: '0.0.0.0',
  uiPort: 1880,
  flowFile: '/data/flows.json',
  credentialSecret: secret('node_red_credential_secret'),
  adminAuth: {
    type: 'credentials',
    users: [{
      username: process.env.NODE_RED_ADMIN_USER || 'admin',
      password: secret('node_red_admin_password_hash'),
      permissions: '*'
    }]
  },
  httpNodeRoot: false,
  functionExternalModules: false,
  externalModules: {
    palette: { allowInstall: false, allowUpdate: false, allowUpload: false },
    modules: { allowInstall: false }
  },
  httpAdminMiddleware: (req, res, next) => {
    const isPackageMutation = req.method === 'POST' || req.method === 'DELETE';
    if (isPackageMutation && /^\/nodes(?:\/|$)/.test(req.path)) {
      return res.sendStatus(404);
    }
    next();
  },
  editorTheme: { projects: { enabled: false } },
  logging: { console: { level: 'info', metrics: false, audit: true } }
};
