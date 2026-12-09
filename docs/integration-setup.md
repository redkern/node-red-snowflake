# Integration Testing Setup

This guide prepares the repository for Snowflake live integration tests (SPIKE suite).

## Prerequisites

- A dedicated Snowflake test account with least-privilege service user (recommended)
- Node.js 22 or later
- npm 10+
- Access to two Snowflake account identifiers (org-account format and locator.region format for Snowpipe testing)

## Local Testing

### 1. Prepare environment variables

Create `.env.spike` in the repository root with your Snowflake test credentials:

```bash
# Account identifier (e.g., xy12345.us-east-1)
SNOWFLAKE_TEST_ACCOUNT=your_account_identifier

# Service user (least-privilege account for testing)
SNOWFLAKE_TEST_USER=test_user

# Private key for key-pair auth (PEM format, no passphrase recommended for CI)
SNOWFLAKE_TEST_PRIVATE_KEY="-----BEGIN ENCRYPTED PRIVATE KEY-----
MIIFHDBOBgkqhkiG9w0BBQ0wQTApBgkqhkiG9w0BBQwwHAYIKwYBBQUIAwcECL...
-----END ENCRYPTED PRIVATE KEY-----"

# (Optional) Passphrase if key is encrypted
SNOWFLAKE_TEST_PRIVATE_KEY_PASSPHRASE=your_passphrase

# Warehouse for test queries
SNOWFLAKE_TEST_WAREHOUSE=COMPUTE_WH

# Database for test data
SNOWFLAKE_TEST_DATABASE=TEST_DB

# Schema for test data
SNOWFLAKE_TEST_SCHEMA=PUBLIC

# Role with appropriate privileges
SNOWFLAKE_TEST_ROLE=TEST_ROLE

# (Optional) Snowpipe name for load testing
SNOWFLAKE_TEST_PIPE=TEST_PIPE

# (Optional) Alternate account format for Snowpipe org-account testing
SNOWFLAKE_TEST_ACCOUNT_ALT=your_org.your_account
```

### 2. Create Snowflake objects

Connect to your Snowflake account with an admin user and create the test objects:

```sql
-- Create test database
CREATE TRANSIENT DATABASE IF NOT EXISTS TEST_DB;

-- Create test schema
CREATE TRANSIENT SCHEMA IF NOT EXISTS TEST_DB.PUBLIC;

-- Create test warehouse
CREATE WAREHOUSE IF NOT EXISTS COMPUTE_WH AUTO_SUSPEND = 5;

-- Create least-privilege test role
CREATE ROLE IF NOT EXISTS TEST_ROLE;
GRANT USAGE ON WAREHOUSE COMPUTE_WH TO ROLE TEST_ROLE;
GRANT USAGE ON DATABASE TEST_DB TO ROLE TEST_ROLE;
GRANT USAGE ON SCHEMA TEST_DB.PUBLIC TO ROLE TEST_ROLE;
GRANT CREATE TABLE ON SCHEMA TEST_DB.PUBLIC TO ROLE TEST_ROLE;
GRANT CREATE STAGE ON SCHEMA TEST_DB.PUBLIC TO ROLE TEST_ROLE;
GRANT CREATE PIPE ON SCHEMA TEST_DB.PUBLIC TO ROLE TEST_ROLE;

-- Create test user with key-pair auth
CREATE USER IF NOT EXISTS TEST_USER
  DEFAULT_WAREHOUSE = 'COMPUTE_WH'
  DEFAULT_DATABASE = 'TEST_DB'
  DEFAULT_SCHEMA = 'PUBLIC'
  DEFAULT_ROLE = 'TEST_ROLE';

-- Set public key (after generating with openssl)
ALTER USER TEST_USER SET RSA_PUBLIC_KEY = '<your_public_key>';

-- Assign role to user
GRANT ROLE TEST_ROLE TO USER TEST_USER;

-- Create internal stage for PUT testing
CREATE STAGE IF NOT EXISTS TEST_DB.PUBLIC.TEST_STAGE;

-- Create Snowpipe for load testing
-- (Optional; only if testing Snowpipe integration)
CREATE PIPE IF NOT EXISTS TEST_DB.PUBLIC.TEST_PIPE
  AS
  COPY INTO TEST_DB.PUBLIC.test_table
  FROM @TEST_STAGE/data/
  FILE_FORMAT = (TYPE = JSON);
```

### 3. Generate key pair

If you don't have a key pair yet:

```bash
# Generate private key (unencrypted for CI convenience)
openssl genrsa -out snowflake_private_key.pem 2048

# Generate public key
openssl rsa -in snowflake_private_key.pem -pubout -out snowflake_public_key.pub

# Extract the public key content (without headers)
# and use it in the SQL ALTER USER command above
```

### 4. Run integration tests locally

```bash
# Run all integration tests
npm run test:integration

# Run specific SPIKE suite
npm run test:spike

# Run with custom environment file
node --env-file-if-exists=.env.spike --unhandled-rejections=strict --test --test-force-exit --test-concurrency=1 test/integration/*.test.js
```

## GitHub Actions Setup

### Repository Variables

Set these in GitHub repository settings (Settings > Secrets and variables > Actions):

1. **`SNOWFLAKE_INTEGRATION_ENABLED`** = `true` (enables the integration test job)
2. **`SNOWFLAKE_RELEASE_GATES_PASSED`** = `true` (required by publish workflow)

### Repository Secrets

Add these in the same location (Secrets and variables > Secrets):

1. **`SNOWFLAKE_TEST_ACCOUNT`** – Account identifier
2. **`SNOWFLAKE_TEST_USER`** – Test user name
3. **`SNOWFLAKE_TEST_PRIVATE_KEY`** – Full PEM private key
4. **`SNOWFLAKE_TEST_PRIVATE_KEY_PASSPHRASE`** – (optional) Key passphrase
5. **`SNOWFLAKE_TEST_WAREHOUSE`** – Warehouse name
6. **`SNOWFLAKE_TEST_DATABASE`** – Database name
7. **`SNOWFLAKE_TEST_SCHEMA`** – Schema name
8. **`SNOWFLAKE_TEST_ROLE`** – Role name
9. **`SNOWFLAKE_TEST_PIPE`** – (optional) Snowpipe name
10. **`SNOWFLAKE_TEST_ACCOUNT_ALT`** – (optional) Alternate account format

### Workflow Trigger

The snowflake-integration job in `.github/workflows/ci.yml` runs when:
- `SNOWFLAKE_INTEGRATION_ENABLED` is set to `true` in repository variables
- It is a push to `main` (the job does not run on pull requests because it uses
  a credentialed self-hosted runner)
- All required secrets are configured and non-empty; the workflow checks
  account, user, key, warehouse, database, schema, and role before running tests
- A Linux ARM64 self-hosted runner is online with the `snowflake-egress` label

The local runner used for acceptance is ephemeral and deregisters after one
job. Set `SNOWFLAKE_INTEGRATION_ENABLED=true` only while a matching runner is
online; otherwise keep it false to avoid leaving main-branch jobs queued.

## Troubleshooting

### "SPIKE-X credentials not configured" (skipped tests)
- Ensure `.env.spike` exists with all required variables
- Run `echo $SNOWFLAKE_TEST_ACCOUNT` to verify environment variables are loaded
- For GitHub Actions, verify secrets are added to repository settings

### "Incoming request with IP/Token is not allowed to access Snowflake"
- The account network policy is rejecting the runner's outbound address; this
  is not a key-pair or role-grant failure.
- Prefer a self-hosted GitHub Actions runner with stable egress behind an
  approved NAT IP. Alternatively, have the Snowflake administrator approve a
  suitable network-policy change for the runner's egress. GitHub-hosted runner
  egress addresses can change; do not allow all public IPs.
- The credentialed integration job requires labels
  `self-hosted`, `linux`, `ARM64`, and `snowflake-egress`. It is restricted to
  pushes on `main`; never attach this runner to untrusted pull-request jobs.

### Authentication failures
- Verify the private key is valid: `openssl rsa -in snowflake_private_key.pem -check`
- Confirm the public key is correctly registered in Snowflake: `DESC USER TEST_USER;`
- Check that the user has assigned the TEST_ROLE

### Warehouse/Database access denied
- Verify TEST_ROLE has the required grants (see SQL above)
- Confirm TEST_USER has TEST_ROLE assigned

### Snowpipe tests fail
- Verify the internal stage exists and has correct permissions
- Check that SNOWFLAKE_TEST_PIPE name is correct
- Ensure TEST_ROLE has CREATE PIPE privilege

## Minimal Snowflake test without Snowpipe

If you want to test core functionality without Snowpipe, you can run:

```bash
# Tests will skip Snowpipe-specific cases automatically
SNOWFLAKE_TEST_PIPE="" npm run test:integration
```

This runs all SPIKE tests except SPIKE-6 (Snowpipe REST).

## Production deployment

For production deployments, consider:

1. Using a dedicated Snowflake deployment service account
2. Rotating private keys regularly
3. Using network policies to restrict access
4. Enabling query audit logs
5. Setting appropriate warehouse auto-suspend timers
6. Reviewing query costs in Account > Billing

See [docs/live-spike.md](./live-spike.md) for detailed SPIKE test descriptions.
