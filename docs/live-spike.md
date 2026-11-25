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
| SPIKE-7 | Unregistered key fails as `auth`, key material absent from errors and logs |
| SPIKE-8 | Rotated second key (`RSA_PUBLIC_KEY_2`) logs in (optional) |
| SPIKE-9 | Pooled connection usable after a long idle period (optional, slow) |
| SPIKE-10 | Load file input works inside `loadFileRoots` and is denied outside it |

WIF/IRSA is covered separately in [wif-irsa-runbook.md](wif-irsa-runbook.md) because it must run inside EKS.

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
CREATE DATABASE IF NOT EXISTS REDKERN_SPIKE;
CREATE SCHEMA IF NOT EXISTS REDKERN_SPIKE.SPIKE;
USE SCHEMA REDKERN_SPIKE.SPIKE;
CREATE STAGE IF NOT EXISTS SPIKE_STAGE;
CREATE TABLE IF NOT EXISTS SPIKE_JSON (V VARIANT);
CREATE TABLE IF NOT EXISTS SPIKE_CSV (ID NUMBER, NAME STRING);
CREATE PIPE IF NOT EXISTS SPIKE_PIPE AS
  COPY INTO SPIKE_JSON FROM @SPIKE_STAGE FILE_FORMAT = (TYPE = JSON COMPRESSION = GZIP);

USE ROLE SECURITYADMIN;
CREATE ROLE IF NOT EXISTS REDKERN_SPIKE_ROLE;
GRANT USAGE ON WAREHOUSE REDKERN_SPIKE_WH TO ROLE REDKERN_SPIKE_ROLE;
GRANT USAGE ON DATABASE REDKERN_SPIKE TO ROLE REDKERN_SPIKE_ROLE;
GRANT USAGE ON SCHEMA REDKERN_SPIKE.SPIKE TO ROLE REDKERN_SPIKE_ROLE;
GRANT SELECT, INSERT ON TABLE REDKERN_SPIKE.SPIKE.SPIKE_JSON TO ROLE REDKERN_SPIKE_ROLE;
GRANT SELECT, INSERT ON TABLE REDKERN_SPIKE.SPIKE.SPIKE_CSV TO ROLE REDKERN_SPIKE_ROLE;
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

The machine must reach `*.snowflakecomputing.com` directly. Claude's sandboxed shells cannot, so run this from your own terminal or from CI.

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
