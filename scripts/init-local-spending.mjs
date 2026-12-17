import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from '../server/lib/paths.ts';
import { AI_SEARCH_HARD_CAP_USD } from '../server/ai/spending.ts';
import { storageBackend } from '../server/storage/config.ts';

// Explicit first-run setup for an independent file-backed installation.
if (storageBackend() !== 'file') throw Error('Local setup requires file storage.');
await fs.mkdir(DATA_DIR, { recursive: true });
const file = path.join(DATA_DIR, 'ai-spending.json');
const control = { version: 1, paused: false, perSearchCapUsd: AI_SEARCH_HARD_CAP_USD };
const temp = file + '.' + process.pid + '.tmp';
await fs.writeFile(temp, JSON.stringify(control), { flag: 'wx', mode: 0o600 });
try {
    await fs.link(temp, file);
    console.log('Local spending enabled with a $' + AI_SEARCH_HARD_CAP_USD + ' per-search limit.');
} catch (error) {
    if (error.code !== 'EEXIST') throw error;
    console.log('Existing spending settings preserved.');
} finally {
    await fs.unlink(temp);
}
