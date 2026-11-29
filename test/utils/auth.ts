// test/utils/auth.ts
import { INestApplication } from '@nestjs/common';
import request from 'supertest';

export interface RegisteredUser {
  accessToken: string;
  user: {
    id: string;
    email: string;
    name: string;
    memberships: Array<{ role: string; organization: { id: string } }>;
  };
  organizationId: string;
}

export async function registerUser(
  app: INestApplication,
  overrides: Partial<{
    name: string;
    email: string;
    password: string;
    organizationName: string;
  }> = {},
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

  const accessToken = res.body.accessToken as string;

  // /auth/register returns only { accessToken, organizationId }.
  // Fetch the full profile so callers get a stable `user` object.
  const meRes = await request(app.getHttpServer())
    .get('/api/v1/auth/me')
    .set('Authorization', `Bearer ${accessToken}`)
    .expect(200);

  const user = meRes.body;
  const organizationId =
    (res.body.organizationId as string | undefined) ??
    user.memberships?.[0]?.organization?.id;

  return { accessToken, user, organizationId };
}

export function bearer(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}