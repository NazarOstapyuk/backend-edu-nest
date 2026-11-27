import { readFileSync } from 'fs';
import { join } from 'path';

export const SCRATCH_DB = process.env.QA_DB_NAME ?? 'edunest_qa_pkg';

const mainUrl = (): string => {
  if (process.env.QA_BASE_DATABASE_URL) return process.env.QA_BASE_DATABASE_URL;
  const env = readFileSync(join(__dirname, '../../.env'), 'utf8');
  const line = env.split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='));
  if (!line) throw new Error('DATABASE_URL is missing in .env');
  return line.slice('DATABASE_URL='.length).replace(/^"|"$/g, '');
};

const withDb = (url: string, db: string) => {
  const parsed = new URL(url);
  parsed.pathname = `/${db}`;
  return parsed.toString();
};

export function scratchUrls() {
  if (!/(_qa|_test)/.test(SCRATCH_DB))
    throw new Error(`Refusing to use ${SCRATCH_DB}: not a scratch database`);
  const base = mainUrl();
  const mainDb = new URL(base).pathname.slice(1);
  if (mainDb === SCRATCH_DB)
    throw new Error('Scratch database equals the main database');
  return {
    scratch: withDb(base, SCRATCH_DB),
    admin: withDb(base, 'postgres'),
  };
}
