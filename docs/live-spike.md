# Live Snowflake spike

`test/integration/spike.test.js` runs the real config, query, and load nodes against a Snowflake test account and covers the "Snowflake account gates" in [release-checklist.md](release-checklist.md). Every test is skipped until the variables below are set.

| Test | Gate |
|---|---|
| SPIKE-1 | Key-pair login, Test connection, fingerprint vs `DESC USER`, SDK `retryTimeout` in seconds |
| SPIKE-2 | Per-statement `QUERY_TAG`, `sessionParameters` (TIMEZONE), server-side `STATEMENT_TIMEOUT_IN_SECONDS`, `MULTI_STATEMENT_COUNT=1` rejects two statements |
| SPIKE-3 | Redeploy cancels a running statement (`SYSTEM$WAIT`), verified in query history |
| SPIKE-4 | NUMBER/DATE/TIMESTAMP/VARIANT conversion, INSERT array binds |
| SPIKE-5 | PUT + COPY for NDJSON and CSV, COPY load-metadata idempotency, temp cleanup after a failed COPY |
| SPIKE-6 | Snowpipe `insertFiles` + `loadHistoryScan`, once per account format (`SNOWFLAKE_TEST_ACCOUNT`, `SNOWFLAKE_TEST_ACCOUNT_ALT`) |
| SPIKE-7 | Unregistered key fails as `auth` through the dedicated Test connection path, key material absent from errors and logs |
| SPIKE-8 | Rotated second key (`RSA_PUBLIC_KEY_2`) logs in (optional) |
| SPIKE-9 | Pooled connection usable after a long idle period (optional, slow) |
| SPIKE-10 | Load file input works inside `loadFileRoots` and is denied outside it |
| SPIKE-11 | Array-bind cap rejects oversized batches; opt-in stage binding creates the SDK bind stage and inserts rows |
| SPIKE-12 | Qualified named stage, table stage, named file format and PURGE remove uploaded files after loading |
| SPIKE-13 | Invalid JSON sent through Snowpipe reaches the node's error output with a terminal load failure |
| SPIKE-14 | Config-node close cancels a real running query and drains/disconnects all of its pooled connections |
| SPIKE-15 | Config-node force-close destroys an unreleased connection after the drain timeout |
| SPIKE-16 | Live idle/in-use/waiting gauges track an exhausted pool, queued acquire and completed release |

WIF/IRSA is covered separately in [wif-irsa-runbook.md](wif-irsa-runbook.md) because it must run inside EKS.

The negative-key check uses the dedicated connection because the config node's lifecycle intentionally retries failed pool startup. It does not assert that pooled startup stops retrying after an authentication failure.

SPIKE-6 also resubmits the same file twice with the same REST request ID.
SPIKE-9 waits the full configured duration and requires the same Snowflake
session after returning to the pool; it cannot pass merely by reconnecting.

## Read-only connection check

For an existing key-pair user with read-only access, create a local `.env.readonly` file (ignored by git):

```sh
SNOWFLAKE_TEST_ACCOUNT=your_account_identifier
SNOWFLAKE_TEST_USER=your_user
SNOWFLAKE_TEST_WAREHOUSE=your_warehouse
SNOWFLAKE_TEST_PRIVATE_KEY_PATH=/absolute/path/to/your/snowflake_key.p8
# Optional: SNOWFLAKE_TEST_ROLE=your_role
# Optional: SNOWFLAKE_TEST_PRIVATE_KEY_PASSPHRASE=your_passphrase
```

Keep the file private (`chmod 600 .env.readonly`) and do not share the private key or passphrase. Run `npm run test:readonly` from the source repository root. It connects through the actual config and query nodes and runs two `SELECT` statements to check bindings, numeric conversions, query IDs and a session timezone parameter; it does not create objects or write data. Snowflake query execution can consume warehouse credits. This check does not exercise PUT/COPY, Snowpipe, WIF or the full live acceptance suite. Do not export the credentials into your shell before running the general test suite: the separate spike tests can write data when their required environment variables are present.

## 1. Keys

```sh
mkdir -p ~/Documents/redkern/secrets && cd ~/Documents/redkern/secrets
openssl genrsa 2048 | openssl pkcs8 -topk8 -inform PEM -nocrypt -out spike_key.p8
openssl rsa -in spike_key.p8 -pubout -out spike_key.pub
# optional rotation key
openssl genrsa 2048 | openssl pkcs8 -topk8 -inform PEM -nocrypt -out spike_key2.p8
openssl rsa -in spike_key2.p8 -pubout -out spike_key2.pub
chmod 600 *.p8
```

Paste the body of `spike_key.pub` (without the BEGIN/END lines) into the SQL below. Never commit `.p8` files.

## 2. Snowflake objects (run once as an admin)

```sql
USE ROLE SYSADMIN;
CREATE WAREHOUSE IF NOT EXISTS REDKERN_SPIKE_WH WAREHOUSE_SIZE = XSMALL AUTO_SUSPEND = 60 AUTO_RESUME = TRUE INITIALLY_SUSPENDED = TRUE;
CREATE TRANSIENT DATABASE IF NOT EXISTS REDKERN_SPIKE;
CREATE TRANSIENT SCHEMA IF NOT EXISTS REDKERN_SPIKE.SPIKE;
USE SCHEMA REDKERN_SPIKE.SPIKE;
CREATE STAGE IF NOT EXISTS SPIKE_STAGE;
CREATE TRANSIENT TABLE IF NOT EXISTS SPIKE_JSON (V VARIANT);
CREATE TRANSIENT TABLE IF NOT EXISTS SPIKE_CSV (ID NUMBER, NAME STRING);
CREATE PIPE IF NOT EXISTS SPIKE_PIPE AS
  COPY INTO SPIKE_JSON FROM @SPIKE_STAGE FILE_FORMAT = (TYPE = JSON COMPRESSION = GZIP);

USE ROLE SECURITYADMIN;
CREATE ROLE IF NOT EXISTS REDKERN_SPIKE_ROLE;
GRANT USAGE ON WAREHOUSE REDKERN_SPIKE_WH TO ROLE REDKERN_SPIKE_ROLE;
GRANT USAGE ON DATABASE REDKERN_SPIKE TO ROLE REDKERN_SPIKE_ROLE;
GRANT USAGE ON SCHEMA REDKERN_SPIKE.SPIKE TO ROLE REDKERN_SPIKE_ROLE;
GRANT CREATE STAGE, CREATE FILE FORMAT ON SCHEMA REDKERN_SPIKE.SPIKE TO ROLE REDKERN_SPIKE_ROLE;
GRANT SELECT, INSERT ON TABLE REDKERN_SPIKE.SPIKE.SPIKE_JSON TO ROLE REDKERN_SPIKE_ROLE;
GRANT SELECT, INSERT ON TABLE REDKERN_SPIKE.SPIKE.SPIKE_CSV TO ROLE REDKERN_SPIKE_ROLE;
-- SPIKE-12 exercises the table stage, which requires table ownership.
GRANT OWNERSHIP ON TABLE REDKERN_SPIKE.SPIKE.SPIKE_JSON TO ROLE REDKERN_SPIKE_ROLE COPY CURRENT GRANTS;
GRANT READ, WRITE ON STAGE REDKERN_SPIKE.SPIKE.SPIKE_STAGE TO ROLE REDKERN_SPIKE_ROLE;
GRANT OPERATE, MONITOR ON PIPE REDKERN_SPIKE.SPIKE.SPIKE_PIPE TO ROLE REDKERN_SPIKE_ROLE;

CREATE USER IF NOT EXISTS REDKERN_SPIKE_SVC
  TYPE = SERVICE
  DEFAULT_ROLE = REDKERN_SPIKE_ROLE
  DEFAULT_WAREHOUSE = REDKERN_SPIKE_WH
  RSA_PUBLIC_KEY = '<spike_key.pub body>';
GRANT ROLE REDKERN_SPIKE_ROLE TO USER REDKERN_SPIKE_SVC;
-- optional rotation test
-- ALTER USER REDKERN_SPIKE_SVC SET RSA_PUBLIC_KEY_2 = '<spike_key2.pub body>';
```

CREATE STAGE is needed for the SDK's temporary SYSTEM$BIND stage in SPIKE-11;
CREATE FILE FORMAT and ownership of the disposable JSON table are test-only
requirements of SPIKE-12, not blanket requirements for production query flows.
Do not transfer ownership of existing production tables to run this suite.

## 3. Environment file

Create `.env.spike` in the repository root (ignored by git):

```sh
SNOWFLAKE_TEST_ACCOUNT=myorg-myaccount
# optional second format for the Snowpipe JWT check, e.g. locator.region
SNOWFLAKE_TEST_ACCOUNT_ALT=xy12345.eu-central-1
SNOWFLAKE_TEST_USER=REDKERN_SPIKE_SVC
SNOWFLAKE_TEST_ROLE=REDKERN_SPIKE_ROLE
SNOWFLAKE_TEST_WAREHOUSE=REDKERN_SPIKE_WH
SNOWFLAKE_TEST_DATABASE=REDKERN_SPIKE
SNOWFLAKE_TEST_SCHEMA=SPIKE
SNOWFLAKE_TEST_PRIVATE_KEY_PATH=/Users/<you>/Documents/redkern/secrets/spike_key.p8
SNOWFLAKE_TEST_PIPE=REDKERN_SPIKE.SPIKE.SPIKE_PIPE
# optional
# SNOWFLAKE_TEST_PRIVATE_KEY_2_PATH=/Users/<you>/Documents/redkern/secrets/spike_key2.p8
# SNOWFLAKE_TEST_IDLE_SECONDS=5400
SNOWFLAKE_SPIKE_REPORT=spike-report.json
```

## 4. Run

The machine must reach the account's Snowflake and stage-storage endpoints. Run from an environment with the required network access.

```sh
npm run test:spike
```

The run writes `spike-report.json` with measured values (query tag, timezone offset, timeout timing, cancel status, load results, Snowpipe status per account format). It contains no secrets; attach it to the release evidence and record the outcome in `docs/spec.md`.

In CI, set repository variable `SNOWFLAKE_INTEGRATION_ENABLED=true` and the `SNOWFLAKE_TEST_*` secrets; the `snowflake-integration` job runs the same suite and uploads the report as an artifact.

## 5. Cleanup

```sql
USE ROLE SECURITYADMIN;
DROP USER IF EXISTS REDKERN_SPIKE_SVC;
DROP ROLE IF EXISTS REDKERN_SPIKE_ROLE;
USE ROLE SYSADMIN;
DROP DATABASE IF EXISTS REDKERN_SPIKE;
DROP WAREHOUSE IF EXISTS REDKERN_SPIKE_WH;
```
