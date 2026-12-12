import { validateEnv } from './env';
import { describe, expect, it } from '@jest/globals';

describe('validateEnv', () => {
  const validBaseConfig = {
    DATABASE_URL: 'postgresql://x',
    JWT_SECRET: 'x'.repeat(32),
    OAUTH_TOKEN_ENCRYPTION_KEY: 'k'.repeat(32),
  };

  it('accepts a valid config and applies defaults', () => {
    const env = validateEnv(validBaseConfig);
    expect(env.NODE_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.JWT_TTL_SECONDS).toBe(3600);
    expect(env.OAUTH_TOKEN_ENCRYPTION_KEY).toBe('k'.repeat(32));
  });

  it('trims OAUTH_TOKEN_ENCRYPTION_KEY and accepts keys with at least 32 characters', () => {
    const paddedKey = `  ${'a'.repeat(40)}  `;
    const env = validateEnv({
      ...validBaseConfig,
      OAUTH_TOKEN_ENCRYPTION_KEY: paddedKey,
    });
    expect(env.OAUTH_TOKEN_ENCRYPTION_KEY).toBe('a'.repeat(40));
  });

  it('rejects a missing or short OAUTH_TOKEN_ENCRYPTION_KEY', () => {
    expect(() =>
      validateEnv({
        DATABASE_URL: 'postgresql://x',
        JWT_SECRET: 'x'.repeat(32),
      }),
    ).toThrow(/OAUTH_TOKEN_ENCRYPTION_KEY/);

    expect(() =>
      validateEnv({
        ...validBaseConfig,
        OAUTH_TOKEN_ENCRYPTION_KEY: 'too-short-key',
      }),
    ).toThrow(/OAUTH_TOKEN_ENCRYPTION_KEY/);
  });

  it('rejects a short JWT secret', () => {
    expect(() =>
      validateEnv({
        ...validBaseConfig,
        JWT_SECRET: 'short',
      }),
    ).toThrow(/JWT_SECRET/);
  });

  it('preserves optional Fabric and Power BI configuration keys when provided', () => {
    const env = validateEnv({
      ...validBaseConfig,
      FABRIC_POWERBI_MCP_URL: 'https://api.fabric.microsoft.com/v1/mcp/powerbi',
      PBI_MCP_SCOPE: 'https://analysis.windows.net/powerbi/api/.default',
      PBI_ACCESS_TOKEN: 'delegated-user-token',
    });

    expect(env.FABRIC_POWERBI_MCP_URL).toBe(
      'https://api.fabric.microsoft.com/v1/mcp/powerbi',
    );
    expect(env.PBI_MCP_SCOPE).toBe(
      'https://analysis.windows.net/powerbi/api/.default',
    );
    expect(env.PBI_ACCESS_TOKEN).toBe('delegated-user-token');
  });
});
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */