'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const image = process.argv[2] || 'redkern-snowflake:ci';
const name = `snowflake-smoke-${randomUUID()}`;
const volumes = [];
let containerCreated = false;

function docker(args) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 120000 });
}

try {
  for (const suffix of ['data', 'secrets']) {
    const volume = `${name}-${suffix}`;
    docker(['volume', 'create', volume]);
    volumes.push(volume);
  }
  docker([
    'run', '--rm', '--network', 'none', '--read-only', '--user', 'root',
    '--mount', `type=volume,source=${volumes[0]},target=/data`,
    '--mount', `type=volume,source=${volumes[1]},target=/run/secrets`,
    '--entrypoint', 'node', image, '-e', `
      const fs = require('node:fs');
      const crypto = require('node:crypto');
      const bcrypt = require('bcryptjs');
      const password = crypto.randomBytes(32).toString('hex');
      const values = {
        node_red_admin_password_hash: bcrypt.hashSync(password, 8),
        node_red_credential_secret: crypto.randomBytes(32).toString('hex'),
        prometheus_metrics_token: crypto.randomBytes(32).toString('hex'),
        snowflake_metrics_token: crypto.randomBytes(32).toString('hex'),
        test_password: password
      };
      for (const [name, value] of Object.entries(values)) {
        const file = '/run/secrets/' + name;
        fs.writeFileSync(file, value, { mode: 0o400 });
        fs.chownSync(file, 1000, 1000);
      }
      fs.writeFileSync('/data/flows.json', '[]', { mode: 0o600 });
      fs.chownSync('/data/flows.json', 1000, 1000);
    `
  ]);
  docker([
    'create', '--name', name, '--network', 'none', '--read-only',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
    '--tmpfs', '/tmp:uid=1000,gid=1000,mode=1777',
    '--env', 'NODE_RED_ADMIN_USER=smoke',
    '--mount', `type=volume,source=${volumes[0]},target=/data`,
    '--mount', `type=volume,source=${volumes[1]},target=/run/secrets,readonly`,
    image
  ]);
  containerCreated = true;
  docker(['start', name]);
  docker(['exec', name, 'node', '-e', `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    (async () => {
      const base = 'http://127.0.0.1:1880';
      let ready = false;
      for (let i = 0; i < 90; i += 1) {
        try {
          const response = await fetch(base + '/auth/login');
          assert.equal(response.status, 200);
          ready = true;
          break;
        } catch (error) {
          if (error.cause?.code !== 'ECONNREFUSED') throw error;
          if (i === 89) throw error;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
      assert.equal(ready, true);
      assert.equal((await fetch(base + '/flows')).status, 401);
      const login = await fetch(base + '/auth/token', {
        method: 'POST',
        body: new URLSearchParams({
          client_id: 'node-red-editor', grant_type: 'password', scope: '*',
          username: 'smoke', password: fs.readFileSync('/run/secrets/test_password', 'utf8')
        })
      });
      assert.equal(login.status, 200);
      const { access_token } = await login.json();
      assert.ok(access_token);
      const headers = { authorization: 'Bearer ' + access_token };
      const flows = await fetch(base + '/flows', { headers });
      assert.equal(flows.status, 200);
      assert.deepEqual(await flows.json(), []);
      const editor = await fetch(base + '/nodes', { headers: { ...headers, accept: 'text/html' } });
      assert.equal(editor.status, 200);
      const html = await editor.text();
      for (const type of ['redkern-snowflake-query', 'redkern-snowflake-load']) assert.ok(html.includes(type));
      const settings = await fetch(base + '/settings', { headers });
      assert.equal(settings.status, 200);
      const runtimeSettings = await settings.json();
      assert.equal(runtimeSettings.externalModules.palette.allowInstall, false);
      assert.equal(runtimeSettings.externalModules.palette.allowUpdate, false);
      assert.equal(runtimeSettings.externalModules.palette.allowUpload, false);
      assert.equal(runtimeSettings.externalModules.modules.allowInstall, false);
      assert.throws(() => require.resolve('npm/package.json'), { code: 'MODULE_NOT_FOUND' });
      const installModule = await fetch(base + '/nodes', {
        method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ module: 'test-module' })
      });
      assert.equal(installModule.status, 404);
      const removeModule = await fetch(base + '/nodes/test-module', {
        method: 'DELETE', headers
      });
      assert.equal(removeModule.status, 404);
      const test = await fetch(base + '/redkern/snowflake/test', {
        method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ configId: 'missing-config' })
      });
      assert.equal(test.status, 503);
      assert.equal((await test.json()).code, 'NO_ACTIVE_ENTRIES');
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `]);
  const [inspect] = JSON.parse(docker(['inspect', name]));
  assert.ok(['node', '1000:1000'].includes(inspect.Config.User));
  assert.equal(inspect.HostConfig.ReadonlyRootfs, true);
  assert.equal(inspect.HostConfig.NetworkMode, 'none');
  assert.ok(inspect.HostConfig.CapDrop.includes('ALL'));
  assert.ok(inspect.HostConfig.SecurityOpt.includes('no-new-privileges:true'));
} catch (error) {
  if (containerCreated) {
    const logs = spawnSync('docker', ['logs', name], { encoding: 'utf8', timeout: 30000 });
    if (logs.stdout || logs.stderr) console.error(logs.stdout + logs.stderr);
  }
  throw error;
} finally {
  const commands = [
    ...(containerCreated ? [['rm', '-f', name]] : []),
    ...volumes.map(volume => ['volume', 'rm', volume])
  ];
  for (const args of commands) {
    const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 30000 });
    if (result.error || result.status !== 0) {
      console.error(`Docker smoke cleanup failed: ${result.error?.message || result.stderr}`);
      process.exitCode = 1;
    }
  }
}
if (!process.exitCode) console.log(`PASS: ${image}: authenticated editor, disabled module installation, palette routes, persisted empty flows, non-root/read-only/offline container`);
