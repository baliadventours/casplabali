import fs from 'node:fs';
import path from 'node:path';

const WRANGLER_PATH = path.resolve(process.cwd(), 'wrangler.toml');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DB_ID_LINE_RE = /^(\s*database_id\s*=\s*)"([^"]*)"/m;
const DB_NAME_LINE_RE = /^(\s*database_name\s*=\s*)"([^"]*)"/m;

function stripQuotes(value) {
  return String(value || '')
    .trim()
    .replace(/^['"]+|['"]+$/g, '')
    .trim();
}

function maskId(id) {
  if (id.length <= 8) return '****';
  return `${id.slice(0, 4)}...${id.slice(-4)}`;
}

if (!fs.existsSync(WRANGLER_PATH)) {
  console.error('[D1 Build] ERROR: wrangler.toml not found in project root.');
  process.exit(1);
}

let content = fs.readFileSync(WRANGLER_PATH, 'utf8');
const envId = stripQuotes(
  process.env.D1_DATABASE_ID ||
    process.env.CLOUDFLARE_D1_DATABASE_ID ||
    process.env.CF_D1_DATABASE_ID ||
    ''
);
const envName = stripQuotes(process.env.D1_DATABASE_NAME || '');

const currentIdMatch = content.match(DB_ID_LINE_RE);
if (!currentIdMatch) {
  console.error('[D1 Build] ERROR: No `database_id = "..."` entry found in wrangler.toml.');
  process.exit(1);
}

if (envId) {
  if (!UUID_RE.test(envId)) {
    console.error(
      '[D1 Build] ERROR: D1_DATABASE_ID is set, but it is not a valid D1 UUID (expected format: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).'
    );
    console.error(
      '[D1 Build] Copy the exact Database ID (UUID) from Cloudflare Dashboard → Storage & Databases → D1 SQL Database → your database.'
    );
    process.exit(1);
  }
  content = content.replace(DB_ID_LINE_RE, `$1"${envId}"`);
  console.log(`[D1 Build] Injected D1_DATABASE_ID (${maskId(envId)}) into wrangler.toml.`);
} else {
  const existingId = stripQuotes(currentIdMatch[2]);
  if (!UUID_RE.test(existingId)) {
    console.error('[D1 Build] ERROR: D1_DATABASE_ID environment variable is not set in this build environment.');
    console.error('[D1 Build] To fix this on Cloudflare Workers Builds:');
    console.error('  1. Open Cloudflare Dashboard → Workers & Pages → your Worker (casplabali).');
    console.error('  2. Go to Settings → Build → Build variables and secrets (NOT Runtime Variables).');
    console.error('  3. Add variable: Name = D1_DATABASE_ID, Value = <your D1 Database UUID>.');
    console.error('  4. Save and click Retry deployment.');
    process.exit(1);
  }
  console.log(`[D1 Build] Using database_id already configured in wrangler.toml (${maskId(existingId)}).`);
}

if (envName) {
  if (!/^[a-z0-9][a-z0-9-_]{1,62}$/i.test(envName)) {
    console.error('[D1 Build] ERROR: D1_DATABASE_NAME contains invalid characters.');
    process.exit(1);
  }
  if (DB_NAME_LINE_RE.test(content)) {
    content = content.replace(DB_NAME_LINE_RE, `$1"${envName}"`);
    console.log(`[D1 Build] Updated database_name to "${envName}" in wrangler.toml.`);
  }
}

fs.writeFileSync(WRANGLER_PATH, content, 'utf8');
