import { Module } from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { APP_GUARD } from '@nestjs/core'
import { CacheModule } from '@nestjs/cache-manager'
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler'
import { LoggerModule } from 'nestjs-pino'
import { randomUUID } from 'node:crypto'
import { validateEnv } from './config/env'
import { PrismaModule } from './prisma/prisma.module'
import { AuditModule } from './audit/audit.module'
import { AuthModule } from './auth/auth.module'
import { JwtAuthGuard } from './common/guards/jwt-auth.guard'
import { OrganizationsModule } from './organizations/organizations.module'
import { SemanticModelsModule } from './semantic-models/semantic-models.module'
import { MeasuresModule } from './measures/measures.module'
import { GlossaryModule } from './glossary/glossary.module'
import { HealthModule } from './health/health.module'
import { FabricModule } from './fabric/fabric.module'
import { MembersModule } from './members/members.module'
import { CompanyModule } from './company/company.module'
import { AiModule } from './ai/ai.module'
import { TmdlModule } from './tmdl/tmdl.module'
import { DashboardModule } from './dashbaord/dashboard.module'
import { ChatModule } from './chat/chat.module'
import { MicrosoftAuthModule } from './auth/microsoft/microsoft-auth.module'
import { OktaModule } from './okta/okta.module'
import { VpnModule } from './vpn/vpn.module'
import { AppRegistrationModule } from './appregistration/appregistration.module'
import { UserModule } from './user/user.module'
import { TmdlCompareModule } from './tmdlcompare/tmdlcompare.module'
import { ReportModule } from './report/report.module'
import { ReportViewerModule } from './reportviewer/reportviewer.module'
import { GoldenQuestionsModule } from './goldenquestions/goldenquestions.module'
import { PbirModule } from './pbir/pbir.module'
import { MeasuresImprovedAiModule } from './measuresimprovedai/measuresimprovedai.module'

@Module({
  imports: [
    // -----------------------------------------------------------------------
    // Global in-memory cache.
    // API: @nestjs/cache-manager v3 + cache-manager v5.
    //   - `ttl` is in MILLISECONDS (v5 change; v4 used seconds).
    //   - `isGlobal: true` makes CACHE_MANAGER injectable anywhere without
    //     re-importing CacheModule in feature modules.
    //   - `max` caps the number of entries in the in-memory store.
    // -----------------------------------------------------------------------
    CacheModule.register({
      isGlobal: true,
      ttl: 60 * 60 * 1000, // 1 hour
      max: 500,
    }),
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        genReqId: (req) => {
          // Express headers may be string | string[] | undefined. pino-http
          // expects a string, so normalise defensively.
          const header = req.headers['x-request-id']
          if (typeof header === 'string' && header.length > 0) {
            return header
          }
          if (Array.isArray(header) && header.length > 0) {
            return header[0]
          }
          return randomUUID()
        },
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.headers.x-vercel-oidc-token',
            'req.headers.x-vercel-protection-bypass',
            'req.headers.x-vercel-proxy-signature',
            'req.headers.x-vercel-proxy-signature-ts',
          ],
          censor: '[REDACTED]',
        },
        autoLogging: {
          ignore: (req) => (req.url ?? '').startsWith('/health'),
        },
        transport:
          process.env.NODE_ENV === 'production'
            ? undefined
            : { target: 'pino-pretty' },
      },
    }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    PrismaModule,
    AuditModule,
    AuthModule,
    OrganizationsModule,
    SemanticModelsModule,
    MeasuresModule,
    GlossaryModule,
    HealthModule,
    FabricModule,
    MembersModule,
    CompanyModule,
    AiModule,
    TmdlModule,
    DashboardModule,
    ChatModule,
    MicrosoftAuthModule,
    OktaModule,
    VpnModule,
    AppRegistrationModule,
    UserModule,
    TmdlCompareModule,
    ReportModule,
    ReportViewerModule,
    GoldenQuestionsModule,
    PbirModule,
    MeasuresImprovedAiModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AppModule {}

/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */