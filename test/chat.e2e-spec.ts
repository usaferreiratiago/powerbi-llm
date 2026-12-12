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
import type {
  ChatSessionDetail,
  ChatSessionSummary,
  TmdlChatResponse,
} from '../src/chat/chat.service'
import { TestContext, closeTestApp, createTestApp } from './utils/app'
import { bearer, registerUser } from './utils/auth'
import { cleanDb } from './utils/db'

const TEST_TIMEOUT_MS = 120_000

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

describe('TMDL AI Chat & Multi-Tenant Session Persistence (e2e)', () => {
  let ctx: TestContext

  beforeAll(async () => {
    ctx = await createTestApp()
  }, TEST_TIMEOUT_MS)

  beforeEach(async () => {
    await cleanDb(ctx.prisma)
  }, TEST_TIMEOUT_MS)

  afterEach(() => {
    jest.restoreAllMocks()
  })

  afterAll(async () => {
    await closeTestApp(ctx)
  }, TEST_TIMEOUT_MS)

  it(
    'answers questions using TMDL context and glossary terms, persists the session, and records an audit log',
    async () => {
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
      expect(body.sessionId).toBeTruthy()
      expect(body.userMessageId).toBeTruthy()
      expect(body.assistantMessageId).toBeTruthy()
      expect(body.question).toBe(
        'Which measure calculates Net Sales in sales.tmdl?',
      )
      expect(body.answer).toBeTruthy()
      expect(body.providerUsed).toBeTruthy()
      expect(body.modelUsed).toBeTruthy()
      expect(body.sources.length).toBeGreaterThanOrEqual(1)
      expect(body.sources[0].documentName).toBe('sales.tmdl')
      expect(body.sources[0].matchedObjects).toContain('Net Sales')

      // Continue the conversation in the same session without passing explicit history
      const followUpRes = await request(ctx.app.getHttpServer())
        .post(`/api/v1/organizations/${user.organizationId}/chat/ask`)
        .set(bearer(user.accessToken))
        .send({
          sessionId: body.sessionId,
          question: 'What column does it aggregate?',
          provider: 'auto',
        })
        .expect(201)

      const followUpBody = followUpRes.body as TmdlChatResponse
      expect(followUpBody.sessionId).toBe(body.sessionId)
      expect(followUpBody.userMessageId).toBeTruthy()
      expect(followUpBody.assistantMessageId).toBeTruthy()

      // Retrieve full persisted conversation history
      const sessionDetailRes = await request(ctx.app.getHttpServer())
        .get(
          `/api/v1/organizations/${user.organizationId}/chat/sessions/${body.sessionId}`,
        )
        .set(bearer(user.accessToken))
        .expect(200)

      const detail = sessionDetailRes.body as ChatSessionDetail
      expect(detail.id).toBe(body.sessionId)
      expect(detail.organizationId).toBe(user.organizationId)
      expect(detail.messageCount).toBe(4)
      expect(detail.messages).toHaveLength(4)
      expect(detail.messages.map((m) => m.role)).toEqual([
        'user',
        'assistant',
        'user',
        'assistant',
      ])
      expect(detail.messages[0].content).toBe(
        'Which measure calculates Net Sales in sales.tmdl?',
      )
      expect(detail.messages[1].sources[0].documentName).toBe('sales.tmdl')
      expect(detail.messages[2].content).toBe('What column does it aggregate?')

      const auditLogs = await ctx.prisma.auditLog.findMany({
        where: {
          organizationId: user.organizationId,
          action: 'chat.ask_tmdl',
        },
      })
      expect(auditLogs).toHaveLength(2)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'supports creating, listing, updating, and deleting chat sessions and respects persist=false',
    async () => {
      const user = await registerUser(ctx.app)

      await request(ctx.app.getHttpServer())
        .post(`/api/v1/organizations/${user.organizationId}/tmdl`)
        .set(bearer(user.accessToken))
        .send({
          name: 'inventory.tmdl',
          rawContent: INVENTORY_TMDL,
        })
        .expect(201)

      // Create an empty session explicitly
      const createRes = await request(ctx.app.getHttpServer())
        .post(`/api/v1/organizations/${user.organizationId}/chat/sessions`)
        .set(bearer(user.accessToken))
        .send({ title: 'Inventory Review' })
        .expect(201)

      const createdSession = createRes.body as ChatSessionSummary
      expect(createdSession.title).toBe('Inventory Review')
      expect(createdSession.isPinned).toBe(false)
      expect(createdSession.messageCount).toBe(0)

      // Stateless ask (persist: false) should not create a session
      const statelessRes = await request(ctx.app.getHttpServer())
        .post(`/api/v1/organizations/${user.organizationId}/chat/ask`)
        .set(bearer(user.accessToken))
        .send({
          question: 'How many on hand units exist?',
          persist: false,
        })
        .expect(201)

      const statelessBody = statelessRes.body as TmdlChatResponse
      expect(statelessBody.sessionId).toBeNull()
      expect(statelessBody.userMessageId).toBeNull()
      expect(statelessBody.assistantMessageId).toBeNull()

      // Rename and pin the session
      const patchRes = await request(ctx.app.getHttpServer())
        .patch(
          `/api/v1/organizations/${user.organizationId}/chat/sessions/${createdSession.id}`,
        )
        .set(bearer(user.accessToken))
        .send({ title: 'Pinned Inventory Audit', isPinned: true })
        .expect(200)

      const updatedSession = patchRes.body as ChatSessionSummary
      expect(updatedSession.title).toBe('Pinned Inventory Audit')
      expect(updatedSession.isPinned).toBe(true)

      // List sessions for the organization
      const listRes = await request(ctx.app.getHttpServer())
        .get(`/api/v1/organizations/${user.organizationId}/chat/sessions`)
        .query({ mine: 'true' })
        .set(bearer(user.accessToken))
        .expect(200)

      const listBody = listRes.body as { items: ChatSessionSummary[] }
      expect(listBody.items).toHaveLength(1)
      expect(listBody.items[0].id).toBe(createdSession.id)
      expect(listBody.items[0].isPinned).toBe(true)

      // Delete session
      await request(ctx.app.getHttpServer())
        .delete(
          `/api/v1/organizations/${user.organizationId}/chat/sessions/${createdSession.id}`,
        )
        .set(bearer(user.accessToken))
        .expect(204)

      await request(ctx.app.getHttpServer())
        .get(
          `/api/v1/organizations/${user.organizationId}/chat/sessions/${createdSession.id}`,
        )
        .set(bearer(user.accessToken))
        .expect(404)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'enforces multi-tenant isolation across organizations for sessions and messages',
    async () => {
      const tenantA = await registerUser(ctx.app, {
        email: 'tenant-a@example.com',
        organizationName: 'Tenant A Corp',
      })
      const tenantB = await registerUser(ctx.app, {
        email: 'tenant-b@example.com',
        organizationName: 'Tenant B Corp',
      })

      await request(ctx.app.getHttpServer())
        .post(`/api/v1/organizations/${tenantA.organizationId}/tmdl`)
        .set(bearer(tenantA.accessToken))
        .send({
          name: 'sales.tmdl',
          rawContent: SALES_TMDL,
        })
        .expect(201)

      const askTenantA = await request(ctx.app.getHttpServer())
        .post(`/api/v1/organizations/${tenantA.organizationId}/chat/ask`)
        .set(bearer(tenantA.accessToken))
        .send({
          question: 'Explain Net Sales',
          sessionTitle: 'Confidential Tenant A Session',
        })
        .expect(201)

      const sessionAId = (askTenantA.body as TmdlChatResponse).sessionId!
      expect(sessionAId).toBeTruthy()

      // Tenant B listing their own sessions must not see Tenant A's session
      const listTenantB = await request(ctx.app.getHttpServer())
        .get(`/api/v1/organizations/${tenantB.organizationId}/chat/sessions`)
        .set(bearer(tenantB.accessToken))
        .expect(200)

      expect(
        (listTenantB.body as { items: ChatSessionSummary[] }).items,
      ).toEqual([])

      // Tenant B trying to read or append to Tenant A's session under Tenant B's orgId gets 404
      await request(ctx.app.getHttpServer())
        .get(
          `/api/v1/organizations/${tenantB.organizationId}/chat/sessions/${sessionAId}`,
        )
        .set(bearer(tenantB.accessToken))
        .expect(404)

      await request(ctx.app.getHttpServer())
        .post(`/api/v1/organizations/${tenantB.organizationId}/chat/ask`)
        .set(bearer(tenantB.accessToken))
        .send({
          sessionId: sessionAId,
          question: 'Cross-tenant hijack attempt',
        })
        .expect(404)

      // Tenant B calling Tenant A's organization route is blocked by OrgAccessGuard
      await request(ctx.app.getHttpServer())
        .get(`/api/v1/organizations/${tenantA.organizationId}/chat/sessions`)
        .set(bearer(tenantB.accessToken))
        .expect(403)
    },
    TEST_TIMEOUT_MS,
  )

  it(
    'blocks non-member org IDs on guarded chat routes',
    async () => {
      const user = await registerUser(ctx.app)

      await request(ctx.app.getHttpServer())
        .post('/api/v1/organizations/not-a-uuid/chat/ask')
        .set(bearer(user.accessToken))
        .send({ question: 'What is Net Sales?' })
        .expect(403)

      await request(ctx.app.getHttpServer())
        .post(
          '/api/v1/organizations/01900000-0000-7000-8000-000000000000/chat/ask',
        )
        .set(bearer(user.accessToken))
        .send({ question: 'What is Net Sales?' })
        .expect(403)
    },
    TEST_TIMEOUT_MS,
  )
})
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */