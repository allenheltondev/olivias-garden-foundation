# Seed request keys in Parameter Store

Okra API reads two environment-specific SSM `SecureString` parameters in the same AWS account and Region as its Lambda:

| Parameter | Readers | Purpose |
| --- | --- | --- |
| `/ogf/okra/<env>/seed-request-ip-hash-key` | Okra API | Stable, keyed fingerprints for duplicate-IP screening |
| `/ogf/okra/<env>/seed-request-ref-signing-key` | Okra API and Web API | Sign and verify pay-it-forward references |

Use standard-tier parameters with the AWS-managed SSM key (`alias/aws/ssm`).
The SAM templates contain only parameter names, and the app roles can call
`ssm:GetParameter` only for the relevant exact ARN(s). Do not give GitHub
Actions access to the values or permission to write the parameters. If you
choose a customer-managed KMS key instead, grant the runtime roles decrypt
access to that key separately.

## Before deploying

1. Provision the two parameters for staging **before opening a PR that
   deploys to shared staging**. Provision them for production before merging.
2. Check whether the old Secrets Manager resources ever deployed in each
   environment. If they did, copy each existing value into the corresponding
   SSM parameter **before** deploying the new template: CloudFormation removes
   the old resources, and changing the values would invalidate previously
   issued donation references and break comparisons with historical IP hashes.
   For the old IP hash key, obtain its physical ID from the Okra stack's
   `SeedRequestIpHashKey` logical resource. Use the old
   `SeedRequestRefSigningKey` physical ID for the signing key. Only generate
   a new value when no prior key existed in that environment. Do not overwrite
   an existing SSM parameter without a planned rotation.
3. Deploy the matching Okra and Web API revisions. Run the production
   workflows that touch the Okra stack serially. Verify new seed requests
   have an IP fingerprint when an IP is available and can initiate optional
   checkout with the issued reference. Do not rotate either key as part of
   the cutover.

## Bootstrap fresh keys from an AWS profile

From the repository root, with Node.js 24 and the workspace dependencies
installed, run this once per environment. It works in PowerShell, Bash,
or a regular Windows terminal; WSL is not needed.

```powershell
npm run seed-requests:bootstrap-keys -w services/okra-api -- --profile your-production-profile --environment prod
```

Use `--environment staging` and the appropriate profile for staging. If the
profile uses SSO, sign in with `aws sso login --profile <profile>` first. The
command defaults to `us-east-1`; use `--region` when needed, and
`--account-id <12-digit-account-id>` to refuse writes into a different account.
The profile needs `ssm:PutParameter` for the two target names, and
`ssm:GetParameter` to check an existing parameter's type on retry. The command
creates both keys with distinct values, never prints their values, and leaves
existing parameters unchanged. Use it only when no prior Secrets Manager key
needs to be preserved.

## Copy an existing legacy key

With an authenticated AWS CLI and Python 3 on a trusted machine, verify the
target account and choose the environment and key. Run once per parameter.
Set `OLD_SECRET_ID` to the previous secret's name or ARN.
This sends the value via stdin and does not echo it, put it in shell history or
pass it as a process argument. Do not use CLI debug logging.

```bash
export ENVIRONMENT=staging AWS_REGION=us-east-1
export KEY_NAME=seed-request-ip-hash-key  # or seed-request-ref-signing-key
export OLD_SECRET_ID=...  # previous secret name or ARN

python3 - <<'PY'
import json
import os
import subprocess

env = os.environ["ENVIRONMENT"]
key = os.environ["KEY_NAME"]
region = os.environ["AWS_REGION"]
if env not in ("staging", "prod") or key not in (
    "seed-request-ip-hash-key", "seed-request-ref-signing-key"
):
    raise SystemExit("Invalid environment or key name")
old_id = os.environ["OLD_SECRET_ID"]
aws = ["aws", "--region", region, "--no-cli-pager"]
result = subprocess.check_output(
    aws + ["secretsmanager", "get-secret-value", "--secret-id", old_id, "--output", "json"]
)
value = json.loads(result).get("SecretString")
if not value:
    raise SystemExit("Existing secret has no string value; nothing was written")
subprocess.run(
    aws + ["ssm", "put-parameter", "--cli-input-json", "file:///dev/stdin", "--query", "Version"],
    input=json.dumps({
        "Name": f"/ogf/okra/{env}/{key}",
        "Type": "SecureString",
        "Tier": "Standard",
        "Overwrite": False,
        "Value": value,
    }).encode(),
    check=True,
)
PY
```

Use the correct old secret ID for each copy. If the other key did not exist, use
the fresh-key command after copying the existing one. An existing parameter
causes the copy command to fail without
overwriting it. If an SSM read fails at runtime, Okra still accepts requests
but skips the affected fingerprint or reference; Web API refuses to verify
references without the configured key.
