# AI Governance Platform — API

Multi-tenant NestJS back-end for LLM-ready semantic governance (measures, glossary,
approval workflow, audit trail). Neon Postgres + Prisma.

## Quick start

```bash
cp .env.example .env        # fill DATABASE_URL (pooled) and DIRECT_URL (direct) from Neon
npm install                 # also runs `prisma generate`
npm run db:migrate:deploy   # apply migrations
npm run db:seed             # optional demo data
npm run start:dev           # http://localhost:3000/docs
```

## Key rules

- Every business table carries `organizationId`; every query is scoped by it.
- Routes live under `/api/v1/organizations/:orgId/...` and pass `OrgAccessGuard`.
- Roles: VIEWER < EDITOR < ADMIN < OWNER.
- Editing a measure revokes its approval; `/llm-context` returns approved measures only.
- Schema changes: edit `prisma/schema.prisma` → `npm run db:migrate:dev -- --name <change>` → commit.
