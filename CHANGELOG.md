# Changelog

All notable changes to this project are documented here.

## 1.0.0-alpha.2

Security:

- Load node no longer treats a string payload that matches an existing path as a file. Local file input now requires `inputKind: file` on the node and an allowlist of directories (`loadFileRoots`) on the config node; paths are resolved through symlinks and confined to that list.

Fixes:

- `retryTimeout` is passed to `snowflake-sdk` in seconds (`max(300, loginTimeoutS)`) instead of milliseconds, which had turned a 30 s setting into an 8-hour login retry window.
- `sessionParameters` now takes effect: they are validated and sent with every statement (query, PUT, COPY, connection test). Palette-owned parameters are rejected.
- Snowpipe JWT uses the account identifier without region/cloud/privatelink suffixes and is re-signed for every REST call.
- Editor Test connection is bounded by `loginTimeoutS`, redacts driver errors, and returns 4xx public errors (`kit.PublicError` rejects 5xx, so the previous 503 responses surfaced as generic 500s).
- Pool gauges carry a `config` label so several config nodes no longer overwrite each other.
- Concurrent acquires share one `factoryCreateError` listener (no `MaxListenersExceededWarning` above 10 waiters).
- Workload Identity now sends `workloadIdentityProvider` (default `AWS`, configurable AWS/AZURE/GCP, optional AWS outbound JWT); `snowflake-sdk` rejects `WORKLOAD_IDENTITY` without it, so WIF login could never succeed before.
- Numeric `snowflake-sdk` error codes (for example network error `401001`) are normalized to strings; previously `code.startsWith` threw inside the error path.
- Load editor shows "Data" for nodes saved before `inputKind` existed.

Maintenance:

- Added live Snowflake spike suite (`npm run test:spike`, docs/live-spike.md), WIF/IRSA runbook with smoke flow, legacy comparison script, and publishing guide. Publish workflow upgrades npm to 11.5.1+ for trusted publishing and sends prereleases to the `next` dist-tag.
- License changed to Apache-2.0; added LICENSE, SECURITY.md, .gitignore, `node-red.version`.
- Upgraded `snowflake-sdk` 3.4.1 and `@redkern/node-red-kit` 1.1.0; refreshed lockfile so `npm audit --omit=dev --omit=peer` reports 0 vulnerabilities.

This alpha still has not passed the live Snowflake/EKS spike. See [release checklist](docs/release-checklist.md).

## 1.0.0-alpha.1

- Added config, query, and load Node-RED nodes.
- Added key-pair and Workload Identity authentication configuration.
- Added bounded Snowflake pool lifecycle, query streaming, binds, and legacy message compatibility.
- Added PUT/COPY and Snowpipe REST load paths.
- Added Prometheus metrics, editor dialogs, and mockup-matched palette icons.

This alpha has not passed the live Snowflake/EKS spike or the NFR benchmarks. See [release checklist](docs/release-checklist.md).