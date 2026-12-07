import { GetParameterCommand, PutParameterCommand } from '@aws-sdk/client-ssm';
import { GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import { describe, expect, it, vi } from 'vitest';
import { bootstrapKeys, parseOptions } from '../../scripts/bootstrap-seed-request-keys.mjs';

const accountId = '012345678901';
const options = { profile: 'okra-prod', environment: 'prod', region: 'us-east-1', accountId };
const alreadyExists = () => Object.assign(new Error('not for output'), { name: 'ParameterAlreadyExists' });

function setup(responses = vi.fn().mockResolvedValue({ Version: 1 })) {
  const sts = { send: vi.fn().mockResolvedValue({ Account: accountId }) };
  const ssm = { send: responses };
  const generate = vi.fn().mockReturnValueOnce('test-key-one').mockReturnValueOnce('test-key-two');
  const log = vi.fn();
  return { sts, ssm, generate, log };
}

describe('seed request key bootstrap', () => {
  it('requires a profile and environment; parses optional target settings', () => {
    expect(() => parseOptions(['--environment', 'prod'])).toThrow('--profile');
    expect(() => parseOptions(['--profile', 'prod'])).toThrow('--environment');
    expect(parseOptions(['--profile', 'okra-prod', '--environment', 'prod', '--account-id', accountId]))
      .toEqual(options);
    expect(parseOptions(['--help'])).toEqual({ help: true });
  });

  it('creates two distinct encrypted keys without outputting either value', async () => {
    const deps = setup();
    await bootstrapKeys(options, deps);
    expect(deps.sts.send).toHaveBeenCalledWith(expect.any(GetCallerIdentityCommand));
    expect(deps.ssm.send).toHaveBeenCalledTimes(2);
    const calls = deps.ssm.send.mock.calls.map(([command]) => {
      expect(command).toBeInstanceOf(PutParameterCommand);
      return command.input;
    });
    expect(calls).toEqual([
      { Name: '/ogf/okra/prod/seed-request-ip-hash-key', Value: 'test-key-one', Type: 'SecureString', Tier: 'Standard', KeyId: 'alias/aws/ssm', Overwrite: false },
      { Name: '/ogf/okra/prod/seed-request-ref-signing-key', Value: 'test-key-two', Type: 'SecureString', Tier: 'Standard', KeyId: 'alias/aws/ssm', Overwrite: false }
    ]);
    expect(JSON.stringify(deps.log.mock.calls)).not.toContain('test-key');
  });

  it('does not touch SSM when the profile resolves to an unexpected account', async () => {
    const deps = setup();
    await expect(bootstrapKeys({ ...options, accountId: '111111111111' }, deps)).rejects.toThrow('No parameters were written');
    expect(deps.ssm.send).not.toHaveBeenCalled();
  });

  it('leaves an existing SecureString alone and proceeds to the next key', async () => {
    const deps = setup(vi.fn().mockRejectedValueOnce(alreadyExists())
      .mockResolvedValueOnce({ Parameter: { Type: 'SecureString' } }).mockResolvedValueOnce({ Version: 1 }));
    await bootstrapKeys({ ...options, environment: 'staging' }, deps);
    const read = deps.ssm.send.mock.calls[1][0];
    expect(read).toBeInstanceOf(GetParameterCommand);
    expect(read.input).toEqual({ Name: '/ogf/okra/staging/seed-request-ip-hash-key', WithDecryption: false });
    expect(deps.ssm.send.mock.calls[2][0].input.Name).toBe('/ogf/okra/staging/seed-request-ref-signing-key');
  });

  it('rejects a plaintext existing parameter without overwriting it', async () => {
    const deps = setup(vi.fn().mockRejectedValueOnce(alreadyExists())
      .mockResolvedValueOnce({ Parameter: { Type: 'String' } }));
    await expect(bootstrapKeys(options, deps)).rejects.toThrow('not a SecureString');
    expect(deps.ssm.send).toHaveBeenCalledTimes(2);
  });

  it('reports AWS failure type without echoing a potentially sensitive message', async () => {
    const deps = setup(vi.fn().mockRejectedValue(Object.assign(new Error('sensitive'), { name: 'AccessDeniedException' })));
    const error = await bootstrapKeys(options, deps).catch((e: Error) => e);
    expect(error?.message).toContain('AccessDeniedException');
    expect(error?.message).not.toContain('sensitive');
  });
});
