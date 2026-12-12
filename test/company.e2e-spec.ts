import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals'
import request from 'supertest'
import { TestContext, closeTestApp, createTestApp } from './utils/app'
import { bearer, registerUser } from './utils/auth'
import { cleanDb } from './utils/db'

type CompanyResponse = {
  id: string | null
  organizationId: string
  name: string
  logoUrl: string | null
  legalName: string | null
  website: string | null
  industry: string | null
  taxId: string | null
  description: string | null
  createdAt: string | null
  updatedAt: string | null
}

describe('Company profile endpoints (e2e)', () => {
  let ctx: TestContext

  beforeAll(async () => {
    ctx = await createTestApp()
  })

  beforeEach(async () => {
    await cleanDb(ctx.prisma)
  })

  afterAll(async () => {
    await closeTestApp(ctx)
  })

  it('GET /company returns default organization details before a profile is saved', async () => {
    const user = await registerUser(ctx.app)

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/company`)
      .set(bearer(user.accessToken))
      .expect(200)

    const body = res.body as CompanyResponse
    expect(body.organizationId).toBe(user.organizationId)
    expect(typeof body.name).toBe('string')
    expect(body.name.length).toBeGreaterThan(0)
    expect(body.logoUrl).toBeNull()
  })

  it('PUT /company creates and updates company name, logo, and details while recording an audit log', async () => {
    const user = await registerUser(ctx.app)

    const createdRes = await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${user.organizationId}/company`)
      .set(bearer(user.accessToken))
      .send({
        name: 'Northwind Semantic AI',
        logoUrl: 'https://example.com/assets/northwind-logo.png',
        legalName: 'Northwind Semantic AI Inc.',
        website: 'https://northwind.example.com',
        industry: 'Data & AI Governance',
        taxId: '12.345.678/0001-90',
        description: 'Enterprise semantic modeling and governance.',
      })
      .expect(200)

    const created = createdRes.body as CompanyResponse
    expect(created.id).toBeTruthy()
    expect(created.organizationId).toBe(user.organizationId)
    expect(created.name).toBe('Northwind Semantic AI')
    expect(created.logoUrl).toBe('https://example.com/assets/northwind-logo.png')
    expect(created.legalName).toBe('Northwind Semantic AI Inc.')
    expect(created.website).toBe('https://northwind.example.com/')
    expect(created.industry).toBe('Data & AI Governance')
    expect(created.taxId).toBe('12.345.678/0001-90')
    expect(created.description).toBe(
      'Enterprise semantic modeling and governance.',
    )

    const updatedRes = await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${user.organizationId}/company`)
      .set(bearer(user.accessToken))
      .send({
        name: 'Northwind Global Governance',
        logoUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        website: 'northwind.example.com',
      })
      .expect(200)

    const updated = updatedRes.body as CompanyResponse
    expect(updated.id).toBe(created.id)
    expect(updated.name).toBe('Northwind Global Governance')
    expect(updated.logoUrl).toMatch(/^data:image\/png;base64,/)
    expect(updated.website).toBe('https://northwind.example.com/')

    const auditEntries = await ctx.prisma.auditLog.findMany({
      where: {
        organizationId: user.organizationId,
        entity: 'company_profile',
      },
      orderBy: { createdAt: 'asc' },
    })

    expect(auditEntries.length).toBeGreaterThanOrEqual(2)
    expect(auditEntries[0].action).toBe('company.create')
    expect(auditEntries[auditEntries.length - 1].action).toBe('company.update')
  })

  it('isolates company profiles across different organizations', async () => {
    const alice = await registerUser(ctx.app, { email: 'alice@company.test' })
    const bob = await registerUser(ctx.app, { email: 'bob@company.test' })

    await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${alice.organizationId}/company`)
      .set(bearer(alice.accessToken))
      .send({
        name: 'Alice Corp',
        logoUrl: 'https://example.com/alice-logo.svg',
      })
      .expect(200)

    const bobRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${bob.organizationId}/company`)
      .set(bearer(bob.accessToken))
      .expect(200)

    const bobCompany = bobRes.body as CompanyResponse
    expect(bobCompany.name).not.toBe('Alice Corp')
    expect(bobCompany.logoUrl).toBeNull()

    await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${alice.organizationId}/company`)
      .set(bearer(bob.accessToken))
      .send({ name: 'Hijacked Name' })
      .expect(403)
  })

  it('rejects invalid company payloads with 400 and unauthenticated requests with 401', async () => {
    const user = await registerUser(ctx.app)

    await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/company`)
      .expect(401)

    await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${user.organizationId}/company`)
      .set(bearer(user.accessToken))
      .send({
        name: '',
        logoUrl: 'javascript:alert(1)',
      })
      .expect(400)
  })
})
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */