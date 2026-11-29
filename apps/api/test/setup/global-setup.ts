/**
 * Starts an in-process Postgres (PGlite) behind a TCP socket and applies the real
 * Prisma migrations, so e2e tests run the full stack (HTTP -> Nest -> Prisma ->
 * Postgres + triggers) without Docker. Each run starts from an empty database.
 */
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { exec } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      srv.close(() => resolve(port));
    });
  });

export default async function globalSetup(): Promise<void> {
  const db = await PGlite.create();
  const port = await freePort();
  const server = new PGLiteSocketServer({ db, port, host: '127.0.0.1', maxConnections: 4 });
  await server.start();

  // PGlite multiplexes connections onto one backend: use a single Prisma connection
  // and pgbouncer mode (no named prepared statements) to avoid name clashes.
  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable&connection_limit=1&pgbouncer=true`;
  process.env.DATABASE_URL = url;

  // Must be async: the database server runs on this process's event loop.
  await promisify(exec)('npx prisma migrate deploy', {
    cwd: join(__dirname, '..', '..'),
    env: { ...process.env, DATABASE_URL: url },
  });

  (globalThis as Record<string, unknown>).__PGLITE__ = { db, server };
}
