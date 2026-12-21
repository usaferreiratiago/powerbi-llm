-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('OWNER', 'ADMIN', 'EDITOR', 'VIEWER');

-- CreateEnum
CREATE TYPE "SourceType" AS ENUM ('POWER_BI', 'BIGQUERY', 'OTHER');

-- CreateEnum
CREATE TYPE "ModelStatus" AS ENUM ('DRAFT', 'ENRICHED', 'APPROVED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "AiProvider" AS ENUM ('CLAUDE', 'GEMINI', 'OPENAI', 'DEEPSEEK');

-- CreateEnum
CREATE TYPE "ChatRole" AS ENUM ('USER', 'ASSISTANT', 'SYSTEM');

-- CreateEnum
CREATE TYPE "GoldenQuestionPriority" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateTable
CREATE TABLE "organizations" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "golden_questions" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "semanticModelId" TEXT,
    "category" TEXT NOT NULL DEFAULT 'General',
    "question" TEXT NOT NULL,
    "expectedAnswerHint" TEXT,
    "targetTables" JSONB NOT NULL DEFAULT '[]',
    "targetMeasures" JSONB NOT NULL DEFAULT '[]',
    "tags" JSONB NOT NULL DEFAULT '[]',
    "priority" "GoldenQuestionPriority" NOT NULL DEFAULT 'MEDIUM',
    "lastAiAnswer" TEXT,
    "lastAiProvider" TEXT,
    "lastAiEvaluatedAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "golden_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cloud_app_registrations" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "cloudProvider" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'PRODUCTION',
    "azureTenantId" TEXT,
    "azureClientId" TEXT,
    "azureObjectId" TEXT,
    "azureRedirectUri" TEXT,
    "awsAccountId" TEXT,
    "awsRegion" TEXT,
    "awsRoleArn" TEXT,
    "awsExternalId" TEXT,
    "awsClientId" TEXT,
    "gcpProjectId" TEXT,
    "gcpClientId" TEXT,
    "gcpServiceAccountEmail" TEXT,
    "gcpRedirectUri" TEXT,
    "clientSecret" TEXT,
    "clientSecretHint" TEXT,
    "scopes" JSONB NOT NULL DEFAULT '[]',
    "metadata" JSONB,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastValidatedAt" TIMESTAMP(3),
    "lastTestStatus" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cloud_app_registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "okta_integration_configs" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "issuer" TEXT,
    "clientId" TEXT,
    "clientSecret" TEXT,
    "clientSecretHint" TEXT,
    "redirectUri" TEXT,
    "scopes" TEXT DEFAULT 'openid profile email',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "okta_integration_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vpn_integration_configs" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'FORTICLIENT_ZTNA',
    "displayName" TEXT,
    "gatewayHost" TEXT,
    "gatewayPort" INTEGER,
    "ztnaTelemetryUrl" TEXT,
    "profileName" TEXT,
    "realm" TEXT,
    "authMethod" TEXT NOT NULL DEFAULT 'SAML_SSO',
    "clientId" TEXT,
    "clientSecret" TEXT,
    "clientSecretHint" TEXT,
    "apiToken" TEXT,
    "apiTokenHint" TEXT,
    "allowedCidrs" JSONB NOT NULL DEFAULT '[]',
    "requireZtnaPosture" BOOLEAN NOT NULL DEFAULT false,
    "healthCheckPath" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastTestedAt" TIMESTAMP(3),
    "lastTestStatus" TEXT,
    "lastTestLatencyMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vpn_integration_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fabric_integration_configs" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "entraClientId" TEXT,
    "entraClientSecret" TEXT,
    "entraClientSecretHint" TEXT,
    "entraTenantId" TEXT,
    "entraRedirectUri" TEXT,
    "pbiTenantId" TEXT,
    "pbiClientId" TEXT,
    "pbiClientSecret" TEXT,
    "pbiClientSecretHint" TEXT,
    "pbiWorkspaceId" TEXT,
    "pbiDatasetId" TEXT,
    "mcpEndpoint" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fabric_integration_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "company_profiles" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "logoUrl" TEXT,
    "legalName" TEXT,
    "website" TEXT,
    "industry" TEXT,
    "taxId" TEXT,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "company_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_provider_configs" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "provider" "AiProvider" NOT NULL,
    "model" TEXT NOT NULL,
    "baseUrl" TEXT,
    "encryptedKey" TEXT,
    "keyHint" TEXT,
    "systemPrompt" TEXT,
    "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0.2,
    "maxTokens" INTEGER NOT NULL DEFAULT 2048,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_provider_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tmdl_documents" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "semanticModelId" TEXT,
    "name" TEXT NOT NULL,
    "tableName" TEXT,
    "rawContent" TEXT NOT NULL,
    "enrichedContent" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RAW',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tmdl_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "avatarUrl" TEXT,
    "jobTitle" TEXT,
    "phone" TEXT,
    "passwordHash" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "microsoft_identities" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "microsoftObjectId" TEXT NOT NULL,
    "email" TEXT,
    "displayName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "microsoft_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "microsoft_oauth_tokens" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "encryptedTokenCache" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "microsoft_oauth_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "okta_identities" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "oktaSubjectId" TEXT NOT NULL,
    "email" TEXT,
    "displayName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "okta_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'VIEWER',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "semantic_models" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "sourceType" "SourceType" NOT NULL DEFAULT 'POWER_BI',
    "status" "ModelStatus" NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "fabricWorkspaceId" TEXT,
    "fabricArtifactId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "semantic_models_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "measures" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "semanticModelId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "expression" TEXT NOT NULL,
    "description" TEXT,
    "businessDefinition" TEXT,
    "synonyms" JSONB NOT NULL DEFAULT '[]',
    "approved" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "measures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "measures_improved_ai" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "semanticModelId" TEXT NOT NULL,
    "sourceMeasureId" TEXT,
    "name" TEXT NOT NULL,
    "expression" TEXT NOT NULL,
    "description" TEXT,
    "businessDefinition" TEXT,
    "synonyms" JSONB NOT NULL DEFAULT '[]',
    "approved" BOOLEAN NOT NULL DEFAULT false,
    "improvementComparison" TEXT,
    "improvementPercentage" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "measures_improved_ai_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "glossary_terms" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "term" TEXT NOT NULL,
    "definition" TEXT NOT NULL,
    "synonyms" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "glossary_terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entityId" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_sessions" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT,
    "semanticModelId" TEXT,
    "title" TEXT NOT NULL,
    "isPinned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_messages" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "role" "ChatRole" NOT NULL,
    "content" TEXT NOT NULL,
    "providerUsed" TEXT,
    "modelUsed" TEXT,
    "sources" JSONB,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");

-- CreateIndex
CREATE INDEX "golden_questions_organizationId_category_idx" ON "golden_questions"("organizationId", "category");

-- CreateIndex
CREATE INDEX "golden_questions_organizationId_priority_idx" ON "golden_questions"("organizationId", "priority");

-- CreateIndex
CREATE UNIQUE INDEX "golden_questions_organizationId_question_key" ON "golden_questions"("organizationId", "question");

-- CreateIndex
CREATE INDEX "cloud_app_registrations_organizationId_cloudProvider_idx" ON "cloud_app_registrations"("organizationId", "cloudProvider");

-- CreateIndex
CREATE UNIQUE INDEX "cloud_app_registrations_organizationId_cloudProvider_displa_key" ON "cloud_app_registrations"("organizationId", "cloudProvider", "displayName");

-- CreateIndex
CREATE UNIQUE INDEX "okta_integration_configs_organizationId_key" ON "okta_integration_configs"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "vpn_integration_configs_organizationId_key" ON "vpn_integration_configs"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "fabric_integration_configs_organizationId_key" ON "fabric_integration_configs"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "company_profiles_organizationId_key" ON "company_profiles"("organizationId");

-- CreateIndex
CREATE INDEX "ai_provider_configs_organizationId_isActive_idx" ON "ai_provider_configs"("organizationId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "ai_provider_configs_organizationId_provider_key" ON "ai_provider_configs"("organizationId", "provider");

-- CreateIndex
CREATE INDEX "tmdl_documents_organizationId_updatedAt_idx" ON "tmdl_documents"("organizationId", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "tmdl_documents_organizationId_name_key" ON "tmdl_documents"("organizationId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_tokenHash_key" ON "password_reset_tokens"("tokenHash");

-- CreateIndex
CREATE INDEX "password_reset_tokens_userId_idx" ON "password_reset_tokens"("userId");

-- CreateIndex
CREATE INDEX "password_reset_tokens_expiresAt_idx" ON "password_reset_tokens"("expiresAt");

-- CreateIndex
CREATE INDEX "microsoft_identities_userId_idx" ON "microsoft_identities"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "microsoft_identities_tenantId_microsoftObjectId_key" ON "microsoft_identities"("tenantId", "microsoftObjectId");

-- CreateIndex
CREATE INDEX "microsoft_oauth_tokens_tenantId_idx" ON "microsoft_oauth_tokens"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "microsoft_oauth_tokens_userId_tenantId_key" ON "microsoft_oauth_tokens"("userId", "tenantId");

-- CreateIndex
CREATE INDEX "okta_identities_userId_idx" ON "okta_identities"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "okta_identities_issuer_oktaSubjectId_key" ON "okta_identities"("issuer", "oktaSubjectId");

-- CreateIndex
CREATE INDEX "memberships_organizationId_idx" ON "memberships"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_userId_organizationId_key" ON "memberships"("userId", "organizationId");

-- CreateIndex
CREATE INDEX "semantic_models_organizationId_status_idx" ON "semantic_models"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "semantic_models_organizationId_name_key" ON "semantic_models"("organizationId", "name");

-- CreateIndex
CREATE INDEX "measures_organizationId_idx" ON "measures"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "measures_semanticModelId_name_key" ON "measures"("semanticModelId", "name");

-- CreateIndex
CREATE INDEX "measures_improved_ai_organizationId_idx" ON "measures_improved_ai"("organizationId");

-- CreateIndex
CREATE INDEX "measures_improved_ai_sourceMeasureId_idx" ON "measures_improved_ai"("sourceMeasureId");

-- CreateIndex
CREATE UNIQUE INDEX "measures_improved_ai_semanticModelId_name_key" ON "measures_improved_ai"("semanticModelId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "glossary_terms_organizationId_term_key" ON "glossary_terms"("organizationId", "term");

-- CreateIndex
CREATE INDEX "audit_logs_organizationId_createdAt_idx" ON "audit_logs"("organizationId", "createdAt");

-- CreateIndex
CREATE INDEX "chat_sessions_organizationId_updatedAt_idx" ON "chat_sessions"("organizationId", "updatedAt");

-- CreateIndex
CREATE INDEX "chat_sessions_organizationId_userId_updatedAt_idx" ON "chat_sessions"("organizationId", "userId", "updatedAt");

-- CreateIndex
CREATE INDEX "chat_sessions_organizationId_semanticModelId_idx" ON "chat_sessions"("organizationId", "semanticModelId");

-- CreateIndex
CREATE INDEX "chat_messages_sessionId_createdAt_idx" ON "chat_messages"("sessionId", "createdAt");

-- CreateIndex
CREATE INDEX "chat_messages_organizationId_createdAt_idx" ON "chat_messages"("organizationId", "createdAt");

-- AddForeignKey
ALTER TABLE "golden_questions" ADD CONSTRAINT "golden_questions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "golden_questions" ADD CONSTRAINT "golden_questions_semanticModelId_fkey" FOREIGN KEY ("semanticModelId") REFERENCES "semantic_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cloud_app_registrations" ADD CONSTRAINT "cloud_app_registrations_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "okta_integration_configs" ADD CONSTRAINT "okta_integration_configs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vpn_integration_configs" ADD CONSTRAINT "vpn_integration_configs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fabric_integration_configs" ADD CONSTRAINT "fabric_integration_configs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_profiles" ADD CONSTRAINT "company_profiles_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_provider_configs" ADD CONSTRAINT "ai_provider_configs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tmdl_documents" ADD CONSTRAINT "tmdl_documents_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tmdl_documents" ADD CONSTRAINT "tmdl_documents_semanticModelId_fkey" FOREIGN KEY ("semanticModelId") REFERENCES "semantic_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "microsoft_identities" ADD CONSTRAINT "microsoft_identities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "microsoft_oauth_tokens" ADD CONSTRAINT "microsoft_oauth_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "okta_identities" ADD CONSTRAINT "okta_identities_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "semantic_models" ADD CONSTRAINT "semantic_models_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "measures" ADD CONSTRAINT "measures_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "measures" ADD CONSTRAINT "measures_semanticModelId_fkey" FOREIGN KEY ("semanticModelId") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "measures_improved_ai" ADD CONSTRAINT "measures_improved_ai_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "measures_improved_ai" ADD CONSTRAINT "measures_improved_ai_semanticModelId_fkey" FOREIGN KEY ("semanticModelId") REFERENCES "semantic_models"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "glossary_terms" ADD CONSTRAINT "glossary_terms_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_sessions" ADD CONSTRAINT "chat_sessions_semanticModelId_fkey" FOREIGN KEY ("semanticModelId") REFERENCES "semantic_models"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "chat_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

