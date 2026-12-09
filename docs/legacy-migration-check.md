# Legacy migration comparison

Migration to 1.0 is manual: rebuild the legacy path using the new nodes and
validate it in staging before deploying. Automatic migration and production
output parity are not claimed. A before/after comparison using the actual
legacy flow is optional for the release but recommended for each migration;
SNF-Q-9 remains partial until that comparison is performed.

## What is needed

1. A staging Snowflake account and an export of the current Snowflake flow: the init flow that builds the global pool, the function node, and the link-in/link-out around it. Export without credentials (Node-RED export never includes `flows_cred.json`); remove any key that is pasted into node properties and rotate it.
2. Three to five representative `msg.sqlText` values that callers send today, plus one that fails (for example a missing table) and an empty one.

## How the comparison runs (staging)

1. Import the legacy flow into a staging Node-RED that reaches the Snowflake test account.
2. Add the new path next to it: link-in, one `redkern-snowflake-query` node with `allowMsgSql`, `legacyMsgFields`, `errorMode: legacy`, link-out.
3. Feed both paths the same messages from one inject/function node, and capture the complete message after each path (debug node with "complete msg object", or a function node that writes `JSON.stringify(msg)` to a file keyed by case name).
4. Save the captures as `old.json` and `new.json`, each an object keyed by case: `{ "success": {...}, "sqlError": {...}, "emptySql": {...} }`.
5. Run:

   ```sh
   node scripts/compare-legacy-output.js old.json new.json
   ```

   `snoflakeTimings` values and `msg.redkern` are ignored by design (timings differ per run; `redkern` is additive). Everything else must match in shape and value. Exit code 1 means at least one case differs.

Record the result under SNF-Q-9 in [spec.md](spec.md).
