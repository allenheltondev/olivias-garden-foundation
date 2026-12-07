import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { GetParameterCommand, PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { fromIni } from '@aws-sdk/credential-provider-ini';

const KEY_NAMES = ['seed-request-ip-hash-key', 'seed-request-ref-signing-key'];
const ENVIRONMENTS = ['dev', 'staging', 'prod', 'pr'];

const USAGE = 'npm run seed-requests:bootstrap-keys -w services/okra-api -- --profile <aws-profile> --environment <dev|staging|prod|pr> [--region us-east-1] [--account-id <expected-account>]';

export function parseOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      profile: { type: 'string' },
      environment: { type: 'string' },
      region: { type: 'string', default: 'us-east-1' },
      'account-id': { type: 'string' },
      help: { type: 'boolean', short: 'h' }
    }
  });
  if (values.help) return { help: true };
  if (!values.profile?.trim()) throw new Error('Specify a named AWS profile with --profile.');
  if (!ENVIRONMENTS.includes(values.environment)) {
    throw new Error('Specify --environment as dev, staging, prod, or pr.');
  }
  if (!values.region.trim()) throw new Error('The AWS region cannot be empty.');
  if (values['account-id'] !== undefined && !/^\d{12}$/.test(values['account-id'])) {
    throw new Error('--account-id must be a 12-digit AWS account ID.');
  }
  return { profile: values.profile, environment: values.environment, region: values.region, accountId: values['account-id'] };
}

function awsErrorName(error) {
  const name = error?.name;
  return typeof name === 'string' && /^[a-zA-Z][a-zA-Z0-9]{0,79}$/.test(name) ? name : 'AWS error';
}

export async function bootstrapKeys(options, {
  ssm,
  sts,
  generate = () => randomBytes(48).toString('base64url'),
  log = console.log
}) {
  let account;
  try {
    ({ Account: account } = await sts.send(new GetCallerIdentityCommand({})));
  } catch (error) {
    throw new Error(`Could not resolve profile "${options.profile}" (${awsErrorName(error)}). If it uses SSO, sign in first.`);
  }
  if (!account || (options.accountId && account !== options.accountId)) {
    throw new Error(`AWS account check failed (resolved ${account ?? 'no account ID'}). No parameters were written.`);
  }
  log(`AWS profile: ${options.profile}; account: ${account}; region: ${options.region}; environment: ${options.environment}`);
  for (const key of KEY_NAMES) {
    const name = `/ogf/okra/${options.environment}/${key}`;
    try {
      const result = await ssm.send(new PutParameterCommand({
        Name: name,
        Value: generate(),
        Type: 'SecureString',
        Tier: 'Standard',
        KeyId: 'alias/aws/ssm',
        Overwrite: false
      }));
      log(`Created ${name} (version ${result.Version}).`);
    } catch (error) {
      if (error?.name !== 'ParameterAlreadyExists') {
        throw new Error(`Could not create ${name} (${awsErrorName(error)}). Retry is safe after resolving the error.`);
      }
      let parameter;
      try {
        ({ Parameter: parameter } = await ssm.send(new GetParameterCommand({ Name: name, WithDecryption: false })));
      } catch (readError) {
        throw new Error(`Could not verify existing ${name} (${awsErrorName(readError)}). It was not modified.`);
      }
      if (parameter?.Type !== 'SecureString') {
        throw new Error(`Existing ${name} is not a SecureString. It was not modified.`);
      }
      log(`Already present: ${name} (not changed).`);
    }
  }
}

async function main() {
  let options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }
  const credentials = fromIni({ profile: options.profile });
  const config = { region: options.region, credentials };
  try {
    await bootstrapKeys(options, { ssm: new SSMClient(config), sts: new STSClient(config) });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}
