# Security Policy

## Supported versions

Security fixes are released for the latest published version of `@redkern/node-red-snowflake`.

## Reporting a vulnerability

Report vulnerabilities through GitHub Private Vulnerability Reporting on `redkern/node-red-snowflake` or privately to security@redkern.com. Include the affected version, Node-RED and Node.js versions, impact, and a minimal reproduction. Do not open a public issue for an unpatched vulnerability.

You should receive an acknowledgement within 5 business days. Fixes are coordinated with the reporter before public disclosure.

General support requests belong in GitHub issues or can be sent to support@redkern.com.

## Hardening notes for operators

- Use a dedicated Snowflake service user (`TYPE = SERVICE`) with key-pair or Workload Identity authentication and a least-privilege role.
- Keep `credentialSecret` set in Node-RED settings so `flows_cred.json` is encrypted; prefer `file` or `env` private key sources mounted from a secret store.
- The load node never reads local files unless the node sets "Input is: file path" and the config node lists allowed directories. Keep that list as narrow as possible.
- Protect the fallback metrics endpoint with `REDKERN_SNOWFLAKE_METRICS_TOKEN`; it binds to loopback only.
