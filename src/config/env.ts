import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3000),
  LOG_LEVEL: z.string().default('info'),
  CORS_ORIGINS: z.string().optional(),
  DATABASE_URL: z.string().min(1),
  DIRECT_URL: z.string().optional(),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_TTL_SECONDS: z.coerce.number().default(3600),
  OAUTH_TOKEN_ENCRYPTION_KEY: z
    .string()
    .trim()
    .min(32, 'OAUTH_TOKEN_ENCRYPTION_KEY must contain at least 32 characters'),
  FABRIC_POWERBI_MCP_URL: z.string().optional(),
  PBI_MCP_URL: z.string().optional(),
  PBI_MCP_SCOPE: z.string().optional(),
  FABRIC_OAUTH_SCOPE: z.string().optional(),
  PBI_ACCESS_TOKEN: z.string().optional(),
  FABRIC_MCP_ACCESS_TOKEN: z.string().optional(),
  MICROSOFT_FABRIC_TOKEN: z.string().optional(),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(config);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment variables:\n${issues}`);
  }
  return parsed.data;
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */