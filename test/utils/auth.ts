// test/utils/auth.ts
import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';

export interface RegisteredUser {
  accessToken: string;
  user: { id: string; email: string; name: string };
  organizationId: string;
}

export async function registerUser(
  app: INestApplication,
  overrides: Partial<RegisteredUser['user'] & { password: string; organizationName: string }> = {},
): Promise<RegisteredUser> {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const body = {
    name: 'Test User',
    email: `user-${suffix}@test.com`,
    password: 'Test1234!@#$',
    organizationName: `Test Org ${suffix}`,
    ...overrides,
  };

  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/register')
    .send(body)
    .expect(201);

  return res.body as RegisteredUser;
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}