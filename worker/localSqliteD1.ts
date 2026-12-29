import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { D1LikeDatabase, D1LikePreparedStatement } from './d1Engine';

const nodeRequire = createRequire(import.meta.url);

function normalizeParam(val: unknown): any {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (val instanceof Uint8Array) return val;
  if (typeof val === 'number' || typeof val === 'string' || typeof val === 'bigint') {
    return val;
  }
  return JSON.stringify(val);
}

class LocalSqlitePreparedStatement implements D1LikePreparedStatement {
  private readonly rawDb: any;
  private readonly sql: string;
  private params: any[] = [];

  constructor(rawDb: any, sql: string) {
    this.rawDb = rawDb;
    this.sql = sql;
  }

  bind(...values: unknown[]): D1LikePreparedStatement {
    this.params = values.map(normalizeParam);
    return this;
  }

  async first<T = Record<string, any>>(): Promise<T | null> {
    const stmt = this.rawDb.prepare(this.sql);
    const row = stmt.get(...this.params);
    return (row ?? null) as T | null;
  }

  async all<T = Record<string, any>>(): Promise<{ results: T[] }> {
    const stmt = this.rawDb.prepare(this.sql);
    const rows = stmt.all(...this.params);
    return { results: (rows || []) as T[] };
  }

  async run(): Promise<any> {
    const stmt = this.rawDb.prepare(this.sql);
    return stmt.run(...this.params);
  }
}

let cachedLocalD1: D1LikeDatabase | null = null;

export function getLocalSqliteD1(dbFilePath?: string): D1LikeDatabase {
  if (cachedLocalD1) return cachedLocalD1;

  const { DatabaseSync } = nodeRequire('node:sqlite') as {
    DatabaseSync: new (location: string) => any;
  };

  const targetPath =
    dbFilePath || path.resolve(process.cwd(), '.local-d1', 'casplabali.sqlite');
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  const rawDb = new DatabaseSync(targetPath);
  rawDb.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

  cachedLocalD1 = {
    prepare(query: string): D1LikePreparedStatement {
      return new LocalSqlitePreparedStatement(rawDb, query);
    },
    async batch<T = unknown>(statements: D1LikePreparedStatement[]): Promise<T[]> {
      if (statements.length === 0) return [];
      const results: T[] = [];
      rawDb.exec('BEGIN IMMEDIATE');
      try {
        for (const s of statements) {
          results.push((await s.run()) as T);
        }
        rawDb.exec('COMMIT');
        return results;
      } catch (err) {
        try {
          rawDb.exec('ROLLBACK');
        } catch {
          // ignore rollback error if transaction already closed
        }
        throw err;
      }
    },
  };

  return cachedLocalD1;
}
