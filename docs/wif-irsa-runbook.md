# Workload Identity (EKS IRSA) acceptance runbook

**Experimental:** Workload Identity for AWS, Azure and GCP has not been
validated against a live Snowflake account. It is outside the current
production acceptance scope; this runbook is for staging acceptance.

Goal: prove that the palette logs in to Snowflake from an EKS pod with IRSA and no private key. This needs someone with cluster and IAM access; the steps below are written so they can be handed to DevOps as is.

Background: `snowflake-sdk` requires an explicit `workloadIdentityProvider` for `WORKLOAD_IDENTITY` authentication. Since 1.0.0-alpha.2 the config node sends `AWS` by default (configurable: AWS, AZURE, GCP). The default AWS attestation is a SigV4-signed `GetCallerIdentity` request, which needs no extra IAM permissions. The optional "AWS outbound JWT" mode uses `sts:GetWebIdentityToken` and a Snowflake user with an `ISSUER`.

## 1. AWS (DevOps)

1. Create IAM role `redkern-snowflake-wif-staging` with a trust policy for the cluster OIDC provider, limited to the Node-RED service account:

   ```json
   {
     "Effect": "Allow",
     "Principal": { "Federated": "arn:aws:iam::<ACCOUNT_ID>:oidc-provider/<OIDC_PROVIDER>" },
     "Action": "sts:AssumeRoleWithWebIdentity",
     "Condition": { "StringEquals": {
       "<OIDC_PROVIDER>:sub": "system:serviceaccount:<NAMESPACE>:<SERVICE_ACCOUNT>",
       "<OIDC_PROVIDER>:aud": "sts.amazonaws.com"
     } }
   }
   ```

   No permission policies are needed for the default `GetCallerIdentity` method.
2. Annotate the staging Node-RED service account: `eks.amazonaws.com/role-arn: arn:aws:iam::<ACCOUNT_ID>:role/redkern-snowflake-wif-staging` and restart the pod.
3. Confirm the pod has `AWS_ROLE_ARN`, `AWS_WEB_IDENTITY_TOKEN_FILE`, and `AWS_REGION` set, and egress to the regional STS endpoint and `*.snowflakecomputing.com`.

## 2. Snowflake (Snowflake admin)

```sql
USE ROLE SECURITYADMIN;
CREATE USER IF NOT EXISTS REDKERN_SPIKE_WIF
  TYPE = SERVICE
  WORKLOAD_IDENTITY = (TYPE = AWS ARN = 'arn:aws:iam::<ACCOUNT_ID>:role/redkern-snowflake-wif-staging')
  DEFAULT_ROLE = REDKERN_SPIKE_ROLE
  DEFAULT_WAREHOUSE = REDKERN_SPIKE_WH;
GRANT ROLE REDKERN_SPIKE_ROLE TO USER REDKERN_SPIKE_WIF;
```

`REDKERN_SPIKE_ROLE` and `REDKERN_SPIKE_WH` come from [live-spike.md](live-spike.md).

## 3. Node-RED (staging)

1. Install the release candidate tarball into the staging image or user directory.
2. Set env vars on the pod: `SNOWFLAKE_ACCOUNT`, `SNOWFLAKE_WIF_USER=REDKERN_SPIKE_WIF`, `SNOWFLAKE_ROLE=REDKERN_SPIKE_ROLE`, `SNOWFLAKE_WAREHOUSE=REDKERN_SPIKE_WH`.
3. Import [flows/wif-smoke.json](flows/wif-smoke.json) and deploy. The inject node fires once after 5 seconds.
4. Also press "Test connection" on the config node.

## 4. Evidence to collect

- Debug output of `WIF OK` (user, role, account) and the Test connection response.
- Pod log lines prefixed with the palette log prefix; no `WORKLOAD_IDENTITY` or `workloadIdentityProvider` errors.
- Redeploy once and confirm the pool closes and reconnects (status returns to ok).
- Negative check: remove the service account annotation (or use a different role ARN) and confirm the config node reports an auth failure without a login retry loop.

Record the outcome under SNF-AUTH-1 in [spec.md](spec.md) and tick "Verify WIF login from EKS with IRSA" in the release checklist. Remove the user and IAM role after the run if they are not reused for production.
