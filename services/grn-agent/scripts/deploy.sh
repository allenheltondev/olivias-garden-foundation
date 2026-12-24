#!/usr/bin/env bash
# Package and deploy the Good Roots agent runtime stack (services/grn-agent).
#
# Deploys after the GRN backend and grn-mcp: it reads the guidance derived
# table and the API url from the GRN stack and the MCP url from the grn-mcp
# stack, and allows only the grn-mcp host for the grower's token over MCP.
#
# Required env: ENVIRONMENT, GRN_AGENT_STACK_NAME, GRN_STACK_NAME, GRN_MCP_STACK_NAME, AWS_REGION
# Optional env: FOUNDATION_DOMAIN_NAME, DOMAIN_HOSTED_ZONE_ID, GUIDE_MODEL_ID, ENABLE_AGENT_MEMORY,
#   GRANT_DEPLOY_ROLE_PERMISSIONS, AGENT_RUNTIME_VERSIONS_TO_KEEP
# Run from the repository root.
set -euo pipefail

: "${ENVIRONMENT:?}" "${GRN_AGENT_STACK_NAME:?}" "${GRN_STACK_NAME:?}" "${GRN_MCP_STACK_NAME:?}" "${AWS_REGION:?}"

stack_output() {
  local stack="$1" key="$2" value
  value=$(aws cloudformation describe-stacks \
    --stack-name "$stack" \
    --region "$AWS_REGION" \
    --query "Stacks[0].Outputs[?OutputKey=='$key'].OutputValue | [0]" \
    --output text)
  if [ -z "$value" ] || [ "$value" = "None" ]; then
    echo "Stack $stack has no $key output; deploy it first." >&2
    exit 1
  fi
  printf '%s' "$value"
}

GRN_MCP_URL=$(stack_output "$GRN_MCP_STACK_NAME" McpServerUrl)
DERIVED_TABLE=$(stack_output "$GRN_STACK_NAME" GuidanceDerivedTableName)
# Where the runtime reads the grower's entitlements, with the grower's token.
GRN_API_URL=$(stack_output "$GRN_STACK_NAME" ApiUrl)
# The only host the runtime may reach and forward the grower's token to.
MCP_HOST=$(node -e 'const u = new URL(process.argv[1]); if (u.protocol !== "https:") process.exit(1); console.log(u.host.toLowerCase())' "$GRN_MCP_URL")

ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
ARTIFACT_BUCKET="ogf-grn-agent-artifacts-${ACCOUNT_ID}-${AWS_REGION}-${ENVIRONMENT}"

# A private, encrypted bucket for runtime bundles. Created once, then reused.
if ! aws s3api head-bucket --bucket "$ARTIFACT_BUCKET" --region "$AWS_REGION" 2>/dev/null; then
  echo "Creating artifact bucket $ARTIFACT_BUCKET"
  if [ "$AWS_REGION" = "us-east-1" ]; then
    aws s3api create-bucket --bucket "$ARTIFACT_BUCKET" --region "$AWS_REGION"
  else
    aws s3api create-bucket --bucket "$ARTIFACT_BUCKET" --region "$AWS_REGION" \
      --create-bucket-configuration "LocationConstraint=$AWS_REGION"
  fi
  aws s3api put-public-access-block --bucket "$ARTIFACT_BUCKET" \
    --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  aws s3api put-bucket-encryption --bucket "$ARTIFACT_BUCKET" \
    --server-side-encryption-configuration '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
  aws s3api put-bucket-lifecycle-configuration --bucket "$ARTIFACT_BUCKET" \
    --lifecycle-configuration '{"Rules":[{"ID":"expire-old-bundles","Status":"Enabled","Filter":{"Prefix":"grn-agent/"},"Expiration":{"Days":90}}]}'
fi

# The key must change with every build, or CloudFormation keeps the old bundle.
REVISION="${GITHUB_SHA:-$(git rev-parse HEAD)}"
if [ -z "${GITHUB_SHA:-}" ] && [ -n "$(git status --porcelain -- services/grn-agent)" ]; then
  REVISION="${REVISION}-dirty-$(date +%s)"
fi
ARTIFACT_KEY="grn-agent/${REVISION}-${GITHUB_RUN_ATTEMPT:-1}.zip"

npm --workspace services/grn-agent run package
ZIP_PATH="$(pwd)/services/grn-agent/.artifact.zip"
rm -f "$ZIP_PATH"
(cd services/grn-agent/.artifact && zip -qr "$ZIP_PATH" .)
aws s3 cp "$ZIP_PATH" "s3://$ARTIFACT_BUCKET/$ARTIFACT_KEY" --region "$AWS_REGION"

PARAM_OVERRIDES=(
  "EnvironmentName=$ENVIRONMENT"
  "ArtifactBucket=$ARTIFACT_BUCKET"
  "ArtifactKey=$ARTIFACT_KEY"
  "GrnMcpUrl=$GRN_MCP_URL"
  "GrnApiUrl=$GRN_API_URL"
  "McpAllowedHosts=$MCP_HOST"
  "GuidanceDerivedTableName=$DERIVED_TABLE"
  "EnableAgentMemory=${ENABLE_AGENT_MEMORY:-false}"
)
if [ -n "${GUIDE_MODEL_ID:-}" ]; then
  PARAM_OVERRIDES+=("GuideModelId=$GUIDE_MODEL_ID")
fi
if [ -n "${FOUNDATION_DOMAIN_NAME:-}" ] && [ -n "${DOMAIN_HOSTED_ZONE_ID:-}" ]; then
  PARAM_OVERRIDES+=("DomainName=$FOUNDATION_DOMAIN_NAME" "DomainHostedZoneId=$DOMAIN_HOSTED_ZONE_ID")
fi
# Let the stack grant the deploying role the AgentCore permissions it needs
# (assumed-role/<name>/<session> -> <name>).
if [ "${GRANT_DEPLOY_ROLE_PERMISSIONS:-false}" = "true" ]; then
  DEPLOY_ROLE_NAME=$(aws sts get-caller-identity --query Arn --output text | cut -d/ -f2)
  PARAM_OVERRIDES+=("DeployRoleName=$DEPLOY_ROLE_NAME")
fi

# A failed first create leaves ROLLBACK_COMPLETE, which can only be deleted.
STACK_STATUS=$(aws cloudformation describe-stacks \
  --stack-name "$GRN_AGENT_STACK_NAME" \
  --region "$AWS_REGION" \
  --query "Stacks[0].StackStatus" \
  --output text 2>/dev/null || echo "NONE")
# ROLLBACK_FAILED is the same, but some resource could not be removed during
# the rollback (often one that was never created). Delete the stack, and if
# that stops on the same resources, delete again leaving them out.
if [ "$STACK_STATUS" = "ROLLBACK_COMPLETE" ] || [ "$STACK_STATUS" = "ROLLBACK_FAILED" ]; then
  echo "Stack $GRN_AGENT_STACK_NAME is in $STACK_STATUS from a failed first create; deleting it before deploying."
  aws cloudformation delete-stack --stack-name "$GRN_AGENT_STACK_NAME" --region "$AWS_REGION"
  if ! aws cloudformation wait stack-delete-complete --stack-name "$GRN_AGENT_STACK_NAME" --region "$AWS_REGION"; then
    STUCK=$(aws cloudformation describe-stack-resources \
      --stack-name "$GRN_AGENT_STACK_NAME" \
      --region "$AWS_REGION" \
      --query "StackResources[?ResourceStatus=='DELETE_FAILED'].LogicalResourceId" \
      --output text)
    if [ -z "$STUCK" ] || [ "$STUCK" = "None" ]; then
      echo "Could not delete $GRN_AGENT_STACK_NAME and no resource reports DELETE_FAILED." >&2
      exit 1
    fi
    echo "Deleting $GRN_AGENT_STACK_NAME again, leaving out: $STUCK"
    # shellcheck disable=SC2086 # one argument per logical id
    aws cloudformation delete-stack --stack-name "$GRN_AGENT_STACK_NAME" --region "$AWS_REGION" --retain-resources $STUCK
    aws cloudformation wait stack-delete-complete --stack-name "$GRN_AGENT_STACK_NAME" --region "$AWS_REGION"
  fi
fi

# Each deploy publishes a new runtime version and the account caps how many
# there can be, so clear out old ones first. A failure here only warns.
RUNTIME_ARN=$(aws cloudformation describe-stacks \
  --stack-name "$GRN_AGENT_STACK_NAME" \
  --region "$AWS_REGION" \
  --query "Stacks[0].Outputs[?OutputKey=='AgentRuntimeArn'].OutputValue | [0]" \
  --output text 2>/dev/null || true)
if [ -n "$RUNTIME_ARN" ] && [ "$RUNTIME_ARN" != "None" ]; then
  node services/grn-agent/scripts/prune-runtime-versions.mjs "${RUNTIME_ARN##*/}" --keep "${AGENT_RUNTIME_VERSIONS_TO_KEEP:-3}"
fi

sam deploy \
  --template-file services/grn-agent/template.yaml \
  --stack-name "$GRN_AGENT_STACK_NAME" \
  --resolve-s3 \
  --s3-prefix "$GRN_AGENT_STACK_NAME" \
  --region "$AWS_REGION" \
  --capabilities CAPABILITY_IAM \
  --no-fail-on-empty-changeset \
  --parameter-overrides "${PARAM_OVERRIDES[@]}"

WS_URL=$(stack_output "$GRN_AGENT_STACK_NAME" AgentWebSocketUrl)
echo "Good Roots agent WebSocket: $WS_URL"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "websocket-url=$WS_URL" >> "$GITHUB_OUTPUT"
fi
