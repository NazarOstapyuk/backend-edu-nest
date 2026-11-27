import { scratchUrls } from './scratch-db';

process.env.DATABASE_URL = scratchUrls().scratch;
