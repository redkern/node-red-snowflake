# Docker deployment and acceptance

The current acceptance target is Docker, key-pair authentication, and new flows.
EKS/WIF and migration from a production legacy function flow are outside this
target; they remain unverified, not passed.

**Not production-approved yet:** the actual deployment dependency audit has 38
advisory entries (14 high, 24 moderate), including Node-RED registry tar and npm's
bundled dependencies. The real 90-minute same-session pool-idle test passed.
Do not treat that result or a healthy container as a cleared dependency audit.
The offline image scan also retains 1 CRITICAL and 16 HIGH OS package findings;
none currently have a Debian fixed version in the scanned database.

## Image

Build from the source checkout; the npm palette package does not install these
Docker deployment assets into Node-RED.

The root Dockerfile uses an immutable Node 24.23.0 Debian image and a separate
[deployment lockfile](../docker/package-lock.json). Node-RED 5.0.10,
Prometheus 1.0.1, and the local Snowflake palette are installed with `npm ci`.
The image contains no Snowflake keys, editor password, metrics tokens, or
credential-encryption key.

The base image remains digest-pinned, but builds apply available Debian 12
package updates. Release builds must bypass the layer cache to fetch those
updates. OS package versions can consequently change between builds; record
the resulting image ID and scan report for each release.

The deployment uses scoped overrides for Node-RED's `ws` (7.5.14), registry tar
(7.5.24), and npm CLI (12.2.3). The registry invokes npm as a CLI; its version
command and actual Node-RED startup/deploy were tested. The isolated candidate
npm audit reported 16 entries, but the deployed runtime reports 38,
including additional transitive advisory propagation. The installed-image
result is the release blocker; a lockfile-only count cannot clear it.
Root npm overrides do not replace dependencies bundled inside npm; no manual
rewriting or removal of those packages is used to conceal the remaining audit.

The registry's tar dependency stays on its supported 7.x API. A tested upgrade
to tar 8.1.5 broke the registry's `tar.x(...).on(...).end(buffer)` extraction
contract and was removed. Its lower audit count is not a valid fix. Runtime
palette installation and archive upload remain disabled, but this mitigation
does not waive the open dependency gate. The completed OS scan still has
unresolved findings, and hosted release-commit CI is also required.

Two OS findings need further image-specific review rather than automatic
suppression. Debian's [CVE-2023-45853 tracker](https://security-tracker.debian.org/tracker/CVE-2023-45853)
states that the affected MiniZip component is not built from Bookworm's zlib;
the acceptance image has `zlib1g` but no installed MiniZip package.
[CVE-2026-16742](https://security-tracker.debian.org/tracker/CVE-2026-16742)
concerns systemd-homed; the acceptance image lacks the systemd-homed binary.
These observations are limited to the inspected image and do not establish that
all other packages or execution paths are unaffected. The current CI gate
still rejects both findings and no exception has been approved.

## Private configuration

Create a local `.env.docker` (ignored by git). Set account/user/role/warehouse
and absolute paths to existing private files, for example:

```dotenv
SNOWFLAKE_ACCOUNT=your-account-identifier
SNOWFLAKE_USER=your-service-user
SNOWFLAKE_ROLE=your-service-role
SNOWFLAKE_WAREHOUSE=your-warehouse
SNOWFLAKE_DATABASE=REDKERN_SPIKE
SNOWFLAKE_SCHEMA=SPIKE
SNOWFLAKE_PRIVATE_KEY_FILE=/absolute/private/key.p8
NODE_RED_ADMIN_PASSWORD_HASH_FILE=/absolute/private/admin-password-hash
NODE_RED_CREDENTIAL_SECRET_FILE=/absolute/private/credential-secret
PROMETHEUS_METRICS_TOKEN_FILE=/absolute/private/prometheus-token
SNOWFLAKE_METRICS_TOKEN_FILE=/absolute/private/snowflake-token
```

Keep the files outside the repository and restrict their permissions. The
password-hash file must contain a bcrypt hash, not a plaintext editor password.
Use separate, cryptographically random printable secrets for encryption and
the two metrics endpoints (at least 32 characters). Preserve the encryption
secret with backups: replacing it makes existing credentials unreadable.
The supplied key-pair example expects an unencrypted PEM key protected by its
read-only secret mount and filesystem permissions.
On Linux, file-backed Compose secrets must be readable by the runtime UID
1000; use appropriate ownership or narrowly scoped ACLs. Compose does not
remap ownership/mode for these bind-mounted files. Do not make keys
world-readable to work around a permission error.

The role needs USAGE on the warehouse/database/schema and the object-level
rights required by the deployed flows. The bootstrap flow does not create
Snowflake objects or grant privileges.

## Run

```sh
docker compose --env-file .env.docker -p redkern-snowflake build --pull --no-cache
docker compose --env-file .env.docker -p redkern-snowflake up -d --wait
docker compose --env-file .env.docker -p redkern-snowflake ps
docker compose --env-file .env.docker -p redkern-snowflake logs --tail 50
```

Defaults:

- Editor: `http://127.0.0.1:18889`, username `admin` (overridable).
- Prometheus: `http://127.0.0.1:19550/redkern/prom/metrics`, Bearer token required.
- `/data`: named persistent volume for flows and encrypted credentials.
- Non-root process, read-only root filesystem, writable temporary filesystem,
  dropped Linux capabilities and no privilege escalation.
- Runtime palette installation/update/upload and function-module installation
  are disabled. Rebuild the locked image to update dependencies.
- No HTTP-in flow endpoints are enabled. Publish only through a TLS reverse
  proxy with an explicitly reviewed access policy if remote access is needed.

The bootstrap flow has a manual "Check Snowflake" inject node and a Prometheus
exporter. It records the query result in the tab's `snowflakeResult` context.
There is no automatic warehouse query on startup beyond connection readiness.
The healthcheck verifies the editor listener, not Snowflake query success.

The Snowflake fallback is loopback-only inside the container on port 9553 and
requires its own token. It is not published to the host. The Prometheus palette
aggregates Snowflake metrics at the exported endpoint.

Use `docker compose ... down` to stop this project. Do not add `--volumes`
unless intentional deletion of its persisted flows and credentials is desired.

## Container CI gates

Run the credential-free container acceptance check after building:

```sh
node scripts/smoke-docker.js redkern-snowflake:acceptance
```

The check generates isolated credentials and named volumes, preserves an
existing empty flow file, and starts the actual image with no network access.
It verifies editor authentication, palette registration and admin route
behavior, non-root/read-only execution and dropped capabilities. It removes
its container and volumes afterward; it does not touch the running deployment
or use Snowflake keys. It does not replace credentialed Snowflake acceptance.

The CI Docker job builds without cache, runs this smoke, then uses
digest-pinned Trivy 0.77.0. Only its public database download has network access;
the actual image scan runs with `--network none`, with no project/SBOM upload.
The gate rejects any HIGH or CRITICAL OS/library finding, including unfixed
findings, and retains its JSON report. It was verified locally to reject the
current image; it is deliberately not a green release gate yet.

## Verified on 2026-12-08

- Actual container key-pair Test connection and SELECT against REDKERN_SPIKE.
- Editor API rejects unauthenticated access.
- Prometheus requires a token and includes Snowflake and runtime metrics.
- Without the exporter, the loopback Snowflake fallback rejects a missing token
  and serves metrics with its token; the exporter was restored afterward.
- A disconnected test node's harmless password canary was encrypted in
  `flows_cred.json` and absent from plaintext flow files; the node was removed.
- Container runs as `node`, with a read-only root filesystem and loopback-only
  published ports.
- The final palette live suites on Node 22.23.5 and 24.23.0 passed 18 checks
  each, with only the separately executed idle soak skipped. Config drain,
  forced-close disconnection and exact idle/in-use/waiting pool gauges passed.
- The separate Node 24.23.0 / SDK 3.4.1 idle test passed after the full
  5400-second wait, reusing the same Snowflake session (completed 14:33:27 UTC).
- Offline Trivy scan on linux/arm64, Debian 12.15: OS HIGH findings fell from
  22 to 16, and MEDIUM from 115 to 110 after package updates. All six
  fixable OS HIGH package findings were removed; 1 CRITICAL and 16 HIGH
  remain without fixed versions. Library HIGH findings fell from 66 to 65.
  These are package/advisory findings, not counts of unique CVEs.
- Registry tar 7.5.24 passed the exact streaming extraction API used by Node-RED.
- The patched image passed both the isolated offline smoke on Node 24 and
  the real Snowflake/metrics/encrypted-credentials acceptance after deployment.
- CI workflow passed actionlint 1.7.12. The local HIGH/CRITICAL security gate
  returned the expected failure with 82 findings; no exclusions were applied.

## Debian 13 candidate assessment

An isolated candidate used
`node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143`,
the same Debian package-update step, and the same locked application packages.
It passed the offline authenticated container smoke and separate real
Snowflake query, Prometheus/fallback and credential-encryption acceptance.
The working deployment was not switched.

Scanning Debian 13.8 with the same offline database reported no OS CRITICAL
findings but 46 HIGH, compared with 1 CRITICAL and 16 HIGH in patched Debian
12.15. Library findings were unchanged at 65 HIGH and 13 MEDIUM. The newer OS
therefore does not clear the security gate and adds unresolved HIGH package
findings; it was not promoted. These are findings per package/advisory, not
unique CVE counts or a completed exploitability/risk assessment.

Remaining release blockers must be tracked in [release-checklist.md](release-checklist.md);
none are waived by this deployment example.
