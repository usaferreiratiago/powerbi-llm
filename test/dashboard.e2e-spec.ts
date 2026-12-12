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
  DashboardSummaryResponse,
  GeneratedPbipBundle,
} from '../src/dashbaord/dashboard.service'
import { TestContext, closeTestApp, createTestApp } from './utils/app'
import { bearer, registerUser } from './utils/auth'
import { cleanDb } from './utils/db'

type TmdlDoc = {
  id: string
  name: string
  status: string
}

const UNANNOTATED_TMDL = `table SALES_SUMMARY
\tlineageTag: 11111111-1111-1111-1111-111111111111

\tmeasure 'Total Sales' = SUM(SALES_SUMMARY[Amount])
\t\tformatString: #,0.00
\t\tlineageTag: 22222222-2222-2222-2222-222222222222

\tcolumn Amount
\t\tdataType: double
\t\tlineageTag: 33333333-3333-3333-3333-333333333333
\t\tsummarizeBy: sum
\t\tsourceColumn: Amount`

describe('Dashboard summary and PBIP export endpoints (e2e)', () => {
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

  it('computes governance KPIs and object completeness across raw and enriched TMDL documents', async () => {
    const user = await registerUser(ctx.app)

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/glossary`)
      .set(bearer(user.accessToken))
      .send({
        term: 'Total Sales',
        definition: 'Gross and net sales turnover across active channels.',
        synonyms: ['Revenue', 'Sales Amount', 'Turnover'],
      })
      .expect(201)

    const rawRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/tmdl`)
      .set(bearer(user.accessToken))
      .send({
        name: 'raw_model.tmdl',
        rawContent: UNANNOTATED_TMDL,
      })
      .expect(201)

    const enrichTargetRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/tmdl`)
      .set(bearer(user.accessToken))
      .send({
        name: 'enriched_model.tmdl',
        rawContent: UNANNOTATED_TMDL,
      })
      .expect(201)

    const enrichedDoc = enrichTargetRes.body as TmdlDoc
    await request(ctx.app.getHttpServer())
      .post(
        `/api/v1/organizations/${user.organizationId}/tmdl/${enrichedDoc.id}/enrich`,
      )
      .set(bearer(user.accessToken))
      .send({
        useAi: false,
        enrichmentStatus: 'Validated - Glossary',
      })
      .expect(201)

    const summaryRes = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/dashboard/summary`)
      .set(bearer(user.accessToken))
      .expect(200)

    const summary = summaryRes.body as DashboardSummaryResponse
    expect(summary.organizationId).toBe(user.organizationId)
    expect(summary.counts.documents).toBe(2)
    expect(summary.counts.rawDocuments).toBe(1)
    expect(summary.counts.enrichedDocuments).toBe(1)
    expect(summary.counts.glossaryTerms).toBe(1)
    expect(summary.counts.totalObjects).toBe(6)
    expect(summary.counts.tables).toBe(2)
    expect(summary.counts.measures).toBe(2)
    expect(summary.counts.columns).toBe(2)
    expect(summary.kpis.completenessPct).toBeGreaterThan(0)
    expect(summary.kpis.readinessPct).toBeGreaterThan(0)
    expect(summary.kpis.mcpReadyPct).toBeGreaterThan(0)
    expect(summary.byDocument).toHaveLength(2)
    expect(summary.objects).toHaveLength(6)

    const filteredRes = await request(ctx.app.getHttpServer())
      .get(
        `/api/v1/organizations/${user.organizationId}/dashboard/summary?status=ENRICHED&includeObjects=false`,
      )
      .set(bearer(user.accessToken))
      .expect(200)

    const filtered = filteredRes.body as DashboardSummaryResponse
    expect(filtered.counts.documents).toBe(1)
    expect(filtered.counts.enrichedDocuments).toBe(1)
    expect(filtered.objects).toBeUndefined()
    expect((rawRes.body as TmdlDoc).id).toBeTruthy()
  })

  it('generates a customizable default PBIP project bundle (JSON and ZIP) and records audit logs', async () => {
    const user = await registerUser(ctx.app)

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/tmdl`)
      .set(bearer(user.accessToken))
      .send({
        name: 'sales.tmdl',
        rawContent: UNANNOTATED_TMDL,
      })
      .expect(201)

    const customPages = [
      'Executive Overview',
      'Semantic Model',
      'Glossary Coverage',
    ]

    const exportRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/dashboard/export-pbip`)
      .set(bearer(user.accessToken))
      .send({
        format: 'json',
        title: 'Custom Governance Monitor',
        pages: customPages,
        completenessWeight: 0.4,
        manualReviewWeight: 0.2,
        readinessWeight: 0.4,
      })
      .expect(201)

    const bundle = exportRes.body as GeneratedPbipBundle
    expect(bundle.projectName).toBe('Custom_Governance_Monitor')
    expect(bundle.files['Custom_Governance_Monitor.pbip']).toBeDefined()
    expect(
      bundle.files['Custom_Governance_Monitor.Report/definition.pbir'],
    ).toBeDefined()
    expect(
      bundle.files['Custom_Governance_Monitor.Report/definition/report.json'],
    ).toBeDefined()

    const modelTmdl =
      bundle.files[
        'Custom_Governance_Monitor.SemanticModel/definition/model.tmdl'
      ]
    expect(modelTmdl).toBeDefined()
    expect(modelTmdl).toContain('table GovernanceMetrics')
    expect(modelTmdl).toContain('table DocumentsSummary')
    expect(modelTmdl).toContain("measure 'MCP Ready %'")
    expect(modelTmdl).toContain("measure 'Metadata Completeness %'")
    expect(modelTmdl).toContain("measure 'Object Readiness %'")
    expect(modelTmdl).toContain("measure 'Total Objects'")
    expect(modelTmdl).toContain('sales.tmdl')

    expect(bundle.files['data/summary.json']).toBeDefined()

    for (let i = 0; i < customPages.length; i += 1) {
      const pageFile =
        bundle.files[
          `Custom_Governance_Monitor.Report/definition/pages/page_${i + 1}/page.json`
        ]
      expect(pageFile).toBeDefined()
      expect(pageFile).toContain(customPages[i])
    }

    const zipRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/dashboard/export-pbip`)
      .set(bearer(user.accessToken))
      .responseType('arraybuffer')
      .send({
        format: 'zip',
        title: 'Custom Governance Monitor',
        pages: customPages,
      })
      .expect(201)

    expect(zipRes.headers['content-type']).toContain('application/zip')
    expect(zipRes.headers['content-disposition']).toContain(
      'Custom_Governance_Monitor.zip',
    )
    const zipBuf = Buffer.from(zipRes.body as ArrayBuffer)
    expect(zipBuf.subarray(0, 4).toString('binary')).toBe('PK\x03\x04')

    const auditLogs = await ctx.prisma.auditLog.findMany({
      where: {
        organizationId: user.organizationId,
        action: 'dashboard.export_pbip',
      },
    })
    expect(auditLogs).toHaveLength(2)
  })

  it('rejects invalid UUIDs and returns 404 for unknown organizations', async () => {
    const user = await registerUser(ctx.app)

    await request(ctx.app.getHttpServer())
      .get('/api/v1/organizations/not-a-uuid/dashboard/summary')
      .set(bearer(user.accessToken))
      .expect(400)

    await request(ctx.app.getHttpServer())
      .get(
        '/api/v1/organizations/01900000-0000-7000-8000-000000000000/dashboard/summary',
      )
      .set(bearer(user.accessToken))
      .expect(404)
  })
})
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */