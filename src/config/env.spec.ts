import { validateEnv } from './env';

describe('validateEnv', () => {
  it('accepts a valid config and applies defaults', () => {
    const env = validateEnv({ DATABASE_URL: 'postgresql://x', JWT_SECRET: 'x'.repeat(32) });
    expect(env.PORT).toBe(3000);
    expect(env.JWT_TTL_SECONDS).toBe(3600);
  });

  it('rejects a short JWT secret', () => {
    expect(() => validateEnv({ DATABASE_URL: 'postgresql://x', JWT_SECRET: 'short' })).toThrow();
  });
});
