import { execFileSync } from 'child_process';
import { join } from 'path';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { SCRATCH_DB, scratchUrls } from './scratch-db';

export default async function globalSetup() {
  const urls = scratchUrls();
  const admin = new PrismaClient({
    adapter: new PrismaPg({ connectionString: urls.admin }),
  });
  try {
    const rows = await admin.$queryRaw<{ n: number }[]>`
      SELECT 1 AS n FROM pg_database WHERE datname = ${SCRATCH_DB}`;
    if (rows.length === 0)
      await admin.$executeRawUnsafe(`CREATE DATABASE "${SCRATCH_DB}"`);
  } finally {
    await admin.$disconnect();
  }
  const root = join(__dirname, '../..');
  execFileSync(
    process.execPath,
    [join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
    {
      cwd: root,
      env: { ...process.env, DATABASE_URL: urls.scratch },
      stdio: 'pipe',
    },
  );
}
