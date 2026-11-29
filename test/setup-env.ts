// test/setup-env.ts
// Runs before any module (including AppModule) is imported.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'file:./prisma/test-e2e.db';
process.env.JWT_SECRET = 'test-jwt-secret-change-in-production';
process.env.JWT_EXPIRES_IN = '1h';
process.env.CORS_ORIGINS = 'http://localhost:5173';