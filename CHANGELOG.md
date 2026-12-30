# Changelog

All notable changes to this project are documented here.

## 1.0.2 - 2026-12-30

- Fix query results containing NULL values in NUMBER columns when normalizing Snowflake SDK output.
- Make Test connection use unsaved settings, reusing a masked deployed key only when all settings are unchanged and otherwise reporting the missing key.

## 1.0.1 - 2026-12-09

- Add importable query and load example flows and include them in the npm package.
- Update `@redkern/node-red-kit` to 1.5.1.

## 1.0.0 - 2026-12-09

- Scope: key-pair authentication and new flows; Workload Identity is experimental.
- Migrate existing flows manually and validate their behavior in staging; production parity is not claimed.

- Update `@redkern/node-red-kit` to 1.5.0.
- Include the linked setup and Workload Identity documentation in the npm package.
- Add a read-only live connection and SELECT check for existing key-pair users.
- Preserve Base64 padding in public-key fingerprints so Snowpipe JWT issuers match Snowflake.
- Recognize quoted CSV fields by default and allow `FIELD_OPTIONALLY_ENCLOSED_BY` in custom JSON formats.
- Use the SDK connection callback to preserve authentication failures in Test connection instead of a later terminated-connection error.
- Route failed/partial Snowpipe loads to the error output without retrying terminal statuses or non-retryable HTTP 4xx responses.
- Correct live cancellation observation, array-bind output handling, and idempotency file selection; verify quoted CSV content after COPY.
- Add a locked, non-root Docker/key-pair deployment with mounted secrets, authenticated editor/metrics and encrypted credentials; document unresolved runtime dependency advisories.
- Exercise live stage binding, named/table stages, named file formats, purge, Snowpipe duplicate submission and terminal load failure.
- Allow idle timeouts up to 24 hours so the documented 90-minute acceptance test can retain and re-borrow the same session.
- Refresh pool gauges after asynchronous release/destroy completes; add live config drain, forced-close and queued-acquire metrics acceptance.
- Apply Debian security package updates during clean Docker builds and update Node-RED Registry tar to 8.1.5; patch its disabled installer's eager npm lookups and omit npm CLI from the runtime image.
- Add isolated offline Docker smoke and CI image scanning that rejects HIGH/CRITICAL findings without uploading the image or suppressing unfixed advisories.
- Mark Workload Identity authentication experimental in the editor and documentation; existing configurations remain available.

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