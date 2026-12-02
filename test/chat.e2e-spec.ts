import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals'
import request from 'supertest'
import type { TmdlChatResponse } from '../src/chat/chat.service'
import { TestContext, closeTestApp, createTestApp } from './utils/app'
import { bearer, registerUser } from './utils/auth'
import { cleanDb } from './utils/db'

const SALES_TMDL = `table SALES_FACT
\tlineageTag: 11111111-1111-1111-1111-111111111111

\tmeasure 'Net Sales' = SUM(SALES_FACT[NetAmount])
\t\tformatString: #,0.00
\t\tlineageTag: 22222222-2222-2222-2222-222222222222
\t\tannotation Description = Total net revenue after returns and discounts.

\tcolumn NetAmount
\t\tdataType: double
\t\tlineageTag: 33333333-3333-3333-3333-333333333333
\t\tsummarizeBy: sum
\t\tsourceColumn: NetAmount`

const INVENTORY_TMDL = `table STOCK_SNAPSHOT
\tlineageTag: 44444444-4444-4444-4444-444444444444

\tmeasure 'On Hand Units' = SUM(STOCK_SNAPSHOT[UnitsOnHand])
\t\tformatString: #,0
\t\tlineageTag: 55555555-5555-5555-5555-555555555555

\tcolumn UnitsOnHand
\t\tdataType: int64
\t\tlineageTag: 66666666-6666-6666-6666-666666666666
\t\tsummarizeBy: sum
\t\tsourceColumn: UnitsOnHand`

describe('TMDL AI Chat endpoint (e2e)', () => {
  let ctx: TestContext

  beforeAll(async () => {
    ctx = await createTestApp()
  })

  beforeEach(async () => {
    await cleanDb(ctx.prisma)
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  afterAll(async () => {
    await closeTestApp(ctx)
  })

  it('answers questions using TMDL context and glossary terms and records an audit log', async () => {
    const user = await registerUser(ctx.app)

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/glossary`)
      .set(bearer(user.accessToken))
      .send({
        term: 'Net Sales',
        definition: 'Net revenue after discounts and returns.',
        synonyms: ['Net Revenue', 'Turnover'],
      })
      .expect(201)

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/tmdl`)
      .set(bearer(user.accessToken))
      .send({
        name: 'sales.tmdl',
        rawContent: SALES_TMDL,
      })
      .expect(201)

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/tmdl`)
      .set(bearer(user.accessToken))
      .send({
        name: 'inventory.tmdl',
        rawContent: INVENTORY_TMDL,
      })
      .expect(201)

    const res = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/chat/ask`)
      .set(bearer(user.accessToken))
      .send({
        question: 'Which measure calculates Net Sales in sales.tmdl?',
        provider: 'auto',
        history: [
          {
            role: 'user',
            content: 'List the main sales measures available.',
          },
          {
            role: 'assistant',
            content: 'Net Sales is defined on SALES_FACT.',
          },
        ],
      })
      .expect(201)

    const body = res.body as TmdlChatResponse
    expect(body.organizationId).toBe(user.organizationId)
    expect(body.question).toBe(
      'Which measure calculates Net Sales in sales.tmdl?',
    )
    expect(body.answer).toBeTruthy()
    expect(body.providerUsed).toBeTruthy()
    expect(body.modelUsed).toBeTruthy()
    expect(body.sources.length).toBeGreaterThanOrEqual(1)
    expect(body.sources[0].documentName).toBe('sales.tmdl')
    expect(body.sources[0].matchedObjects).toContain('Net Sales')

    const auditLogs = await ctx.prisma.auditLog.findMany({
      where: {
        organizationId: user.organizationId,
        action: 'chat.ask_tmdl',
      },
    })
    expect(auditLogs).toHaveLength(1)
  })

  it('rejects invalid UUIDs and returns 404 for unknown organizations', async () => {
    const user = await registerUser(ctx.app)

    await request(ctx.app.getHttpServer())
      .post('/api/v1/organizations/not-a-uuid/chat/ask')
      .set(bearer(user.accessToken))
      .send({ question: 'What is Net Sales?' })
      .expect(400)

    await request(ctx.app.getHttpServer())
      .post(
        '/api/v1/organizations/01900000-0000-7000-8000-000000000000/chat/ask',
      )
      .set(bearer(user.accessToken))
      .send({ question: 'What is Net Sales?' })
      .expect(404)
  })
})