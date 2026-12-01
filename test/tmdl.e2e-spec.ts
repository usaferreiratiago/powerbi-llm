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
import { TestContext, closeTestApp, createTestApp } from './utils/app'
import { bearer, registerUser } from './utils/auth'
import { cleanDb } from './utils/db'

type TmdlDocumentResponse = {
  id: string
  organizationId: string
  semanticModelId: string | null
  name: string
  tableName: string | null
  rawContent: string
  enrichedContent: string | null
  status: string
  createdAt: string
  updatedAt: string
}

const SAMPLE_RAW_TMDL = `table ACTIVE_CUSTOMER_MONTH
	lineageTag: 1ed64474-25aa-466b-9ede-68352ee31535

	measure '__superprova Hi ticket' = CALCULATE(SUMX(SCONTRINI, SCONTRINI[INCASSATO_VAL]))
		formatString: 0
		isHidden
		lineageTag: 3fa38af1-3c89-4bd7-a30f-986bdeed7052

	column ANNO_COD
		dataType: string
		lineageTag: d6373dc1-e8e2-4586-b235-316816de138c
		summarizeBy: none
		sourceColumn: ANNO_COD

	column TIER_YTD_COD
		dataType: string
		lineageTag: 2ea6e2a0-2311-4706-bc2f-6499a46ba740
		summarizeBy: none
		sourceColumn: TIER_YTD_COD`

describe('TMDL storage and AI + Glossary enrichment endpoints (e2e)', () => {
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

  it('stores original unannotated TMDL, lists it, and retrieves it without modifying rawContent', async () => {
    const user = await registerUser(ctx.app)

    const createRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/tmdl`)
      .set(bearer(user.accessToken))
      .send({
        name: 'ACTIVE_CUSTOMER_MONTH.tmdl',
        rawContent: SAMPLE_RAW_TMDL,
      })
      .expect(201)

    const created = createRes.body as TmdlDocumentResponse
    expect(created.id).toBeTruthy()
    expect(created.organizationId).toBe(user.organizationId)
    expect(created.name).toBe('ACTIVE_CUSTOMER_MONTH.tmdl')
    expect(created.tableName).toBe('ACTIVE_CUSTOMER_MONTH')
    expect(created.rawContent).toBe(SAMPLE_RAW_TMDL)
    expect(created.enrichedContent).toBeNull()
    expect(created.status).toBe('RAW')

    const listRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/tmdl`)
      .set(bearer(user.accessToken))
      .expect(200)

    const items = listRes.body as TmdlDocumentResponse[]
    expect(items).toHaveLength(1)
    expect(items[0].id).toBe(created.id)

    const detailRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/tmdl/${created.id}`)
      .set(bearer(user.accessToken))
      .expect(200)

    const detail = detailRes.body as TmdlDocumentResponse
    expect(detail.rawContent).toBe(SAMPLE_RAW_TMDL)
    expect(detail.enrichedContent).toBeNull()
  })

  it('enriches TMDL using glossary terms/definitions/synonyms combined with AI annotations while preserving original rawContent', async () => {
    const user = await registerUser(ctx.app)

    // 1. Seed glossary entries for table and column matching
    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/glossary`)
      .set(bearer(user.accessToken))
      .send({
        term: 'ACTIVE_CUSTOMER_MONTH',
        definition:
          'Monthly active customer metrics. One row per customer, year, month, and YTD tier.',
        synonyms: ['Active Customers', 'Monthly Customers', 'Customer Activity'],
      })
      .expect(201)

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/glossary`)
      .set(bearer(user.accessToken))
      .send({
        term: 'ANNO_COD',
        definition: 'Calendar year of customer activity.',
        synonyms: ['Calendar Year', 'Year', 'Fiscal Year'],
      })
      .expect(201)

    // 2. Configure an active AI provider for the organization
    await request(ctx.app.getHttpServer())
      .put(`/api/v1/organizations/${user.organizationId}/ai/config`)
      .set(bearer(user.accessToken))
      .send({
        provider: 'OPENAI',
        model: 'gpt-4.1',
        apiKey: 'sk-test-tmdl-enrichment-key',
        isActive: true,
      })
      .expect(200)

    // 3. Store the original unannotated TMDL document
    const createdRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/tmdl`)
      .set(bearer(user.accessToken))
      .send({
        name: 'ACTIVE_CUSTOMER_MONTH.tmdl',
        rawContent: SAMPLE_RAW_TMDL,
      })
      .expect(201)

    const created = createdRes.body as TmdlDocumentResponse

    // 4. Mock outbound OpenAI response returning structured annotations
    const aiJsonResponse = JSON.stringify({
      table: {
        description: 'AI fallback table description.',
        synonyms: ['AI Customer Table'],
      },
      measures: {
        '__superprova Hi ticket': {
          description: 'Technical test measure for receipt total.',
          synonyms: ['scontrino', 'receipt'],
        },
      },
      columns: {
        ANNO_COD: {
          description: 'AI year description.',
          synonyms: ['Annual Period'],
        },
        TIER_YTD_COD: {
          description: 'Year-to-date customer loyalty tier.',
          synonyms: ['Customer Tier', 'YTDTier'],
        },
      },
    })

    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: aiJsonResponse } }],
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json' },
        },
      ),
    )

    // 5. Trigger TMDL enrichment
    const enrichRes = await request(ctx.app.getHttpServer())
      .post(
        `/api/v1/organizations/${user.organizationId}/tmdl/${created.id}/enrich`,
      )
      .set(bearer(user.accessToken))
      .send({
        useAi: true,
        enrichmentStatus: 'Draft - pending client validation',
      })
      .expect(201)

    expect(fetchSpy).toHaveBeenCalledTimes(1)

    const enriched = enrichRes.body as TmdlDocumentResponse
    expect(enriched.status).toBe('ENRICHED')
    expect(enriched.rawContent).toBe(SAMPLE_RAW_TMDL)
    expect(enriched.enrichedContent).toBeTruthy()

    const tmdlText = enriched.enrichedContent!
    // Glossary definition takes precedence for matched glossary terms
    expect(tmdlText).toContain(
      'annotation Description = "Monthly active customer metrics. One row per customer, year, month, and YTD tier."',
    )
    expect(tmdlText).toContain(
      'annotation Description = "Calendar year of customer activity."',
    )
    // AI-enriched descriptions populate non-glossary items
    expect(tmdlText).toContain(
      'annotation Description = "Technical test measure for receipt total."',
    )
    expect(tmdlText).toContain(
      'annotation Description = "Year-to-date customer loyalty tier."',
    )
    // Merged glossary + AI synonyms
    expect(tmdlText).toContain('Active Customers')
    expect(tmdlText).toContain('Annual Period')
    expect(tmdlText).toContain('YTDTier')
    expect(tmdlText).toContain(
      'annotation EnrichmentStatus = "Draft - pending client validation"',
    )
  })

  it('supports glossary-only enrichment when useAi is false, plus update and delete with audit logs', async () => {
    const user = await registerUser(ctx.app)

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/glossary`)
      .set(bearer(user.accessToken))
      .send({
        term: 'TIER_YTD_COD',
        definition: 'Year-to-date customer tier from glossary.',
        synonyms: ['Loyalty Tier', 'YTD Segment'],
      })
      .expect(201)

    const createRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/tmdl`)
      .set(bearer(user.accessToken))
      .send({
        name: 'tier_table.tmdl',
        rawContent: SAMPLE_RAW_TMDL,
      })
      .expect(201)

    const doc = createRes.body as TmdlDocumentResponse

    const enrichRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/tmdl/${doc.id}/enrich`)
      .set(bearer(user.accessToken))
      .send({ useAi: false })
      .expect(201)

    const enriched = enrichRes.body as TmdlDocumentResponse
    expect(enriched.enrichedContent).toContain(
      'annotation Description = "Year-to-date customer tier from glossary."',
    )
    expect(enriched.enrichedContent).toContain('Loyalty Tier')

    const patchRes = await request(ctx.app.getHttpServer())
      .patch(`/api/v1/organizations/${user.organizationId}/tmdl/${doc.id}`)
      .set(bearer(user.accessToken))
      .send({ name: 'tier_table_v2.tmdl' })
      .expect(200)

    expect((patchRes.body as TmdlDocumentResponse).name).toBe(
      'tier_table_v2.tmdl',
    )

    await request(ctx.app.getHttpServer())
      .delete(`/api/v1/organizations/${user.organizationId}/tmdl/${doc.id}`)
      .set(bearer(user.accessToken))
      .expect(204)

    await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/tmdl/${doc.id}`)
      .set(bearer(user.accessToken))
      .expect(404)

    const auditLogs = await ctx.prisma.auditLog.findMany({
      where: {
        organizationId: user.organizationId,
        entity: 'tmdl_document',
      },
      orderBy: { createdAt: 'asc' },
    })

    const actions = auditLogs.map((entry) => entry.action)
    expect(actions).toEqual([
      'tmdl.create',
      'tmdl.enrich',
      'tmdl.update',
      'tmdl.delete',
    ])
  })

  it('isolates TMDL documents across organizations and rejects invalid or unauthenticated requests', async () => {
    const alice = await registerUser(ctx.app, { email: 'alice@tmdl.test' })
    const bob = await registerUser(ctx.app, { email: 'bob@tmdl.test' })

    const createRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${alice.organizationId}/tmdl`)
      .set(bearer(alice.accessToken))
      .send({
        name: 'alice_table.tmdl',
        rawContent: SAMPLE_RAW_TMDL,
      })
      .expect(201)

    const aliceDoc = createRes.body as TmdlDocumentResponse

    // Duplicate name in same organization -> 400
    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${alice.organizationId}/tmdl`)
      .set(bearer(alice.accessToken))
      .send({
        name: 'alice_table.tmdl',
        rawContent: SAMPLE_RAW_TMDL,
      })
      .expect(400)

    // Cross-tenant access -> 403
    await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${alice.organizationId}/tmdl/${aliceDoc.id}`)
      .set(bearer(bob.accessToken))
      .expect(403)

    // Unauthenticated request -> 401
    await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${alice.organizationId}/tmdl`)
      .expect(401)
  })
})