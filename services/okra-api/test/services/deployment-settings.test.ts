import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const okraTemplate = read('../../template.yaml');
const webTemplate = read('../../../web-api/template.yaml');

const SIGNING_KEY = 'SEED_REQUEST_REF_SIGNING_PARAMETER_NAME';
const IP_HASH_KEY = 'SEED_REQUEST_IP_HASH_PARAMETER_NAME';

function parameterPath(template: string, key: string, environment: string) {
  const expression = template.match(new RegExp(`^\\s*${key}: !Sub '([^']+)'$`, 'm'))?.[1];
  expect(expression).toBeDefined();
  return expression?.replace('${EnvironmentName}', environment);
}

describe('Okra deployment settings', () => {
  it('declares the required environment parameter before referencing it', () => {
    const parameters = okraTemplate.split(/^Parameters:\s*$/m)[1]?.split(/^\S/m)[0];
    expect(parameters).toMatch(/^  EnvironmentName:\s*\n    Type: String\s*$/m);
  });

  it.each(['staging', 'prod'])('uses the same signing key path in both APIs for %s', (environment) => {
    const signingPath = `/ogf/okra/${environment}/seed-request-ref-signing-key`;
    expect(parameterPath(okraTemplate, SIGNING_KEY, environment)).toBe(signingPath);
    expect(parameterPath(webTemplate, SIGNING_KEY, environment)).toBe(signingPath);
    expect(parameterPath(okraTemplate, IP_HASH_KEY, environment))
      .toBe(`/ogf/okra/${environment}/seed-request-ip-hash-key`);
  });

  it.each([
    ['deploy-main.yml', '${{ env.ENVIRONMENT }}'],
    ['foundation-web-deploy-reusable.yml', '${{ inputs.environment_name }}'],
    ['pull-request-staging-validation-reusable.yml', 'staging']
  ])('passes the environment to the Okra deploy in %s', (workflow, environment) => {
    const body = read(`../../../../.github/workflows/${workflow}`);
    expect(body).toContain(`"EnvironmentName=${environment}"\n            "DatabaseUrl=$OKRA_DATABASE_URL"`);
  });
});
