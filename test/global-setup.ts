// test/global-setup.ts
import { execSync } from 'node:child_process';
import * as path from 'node:path';

export default async function globalSetup(): Promise<void> {
  const root = path.resolve(__dirname, '..');

  console.log('\n[test] Preparing isolated SQLite database: prisma/test-e2e.db');
  execSync(
    'npx prisma7 db push --schema prisma/schema.prisma --force-reset --skip-generate',
    {
      cwd: root,
      stdio: 'inherit',
      env: {
        ...process.env,
        DATABASE_URL: 'file:./prisma/test-e2e.db',
      },
    },
  );
  console.log('[test] Database ready.\n');
}