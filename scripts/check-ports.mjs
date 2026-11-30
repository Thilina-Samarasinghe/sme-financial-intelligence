#!/usr/bin/env node
// Checks that the ports FinSight uses are free (or held by the expected service).
// Usage: pnpm ports:check
import { createServer } from 'node:net';

const PORTS = [
  { port: 3100, service: 'web (Next.js)' },
  { port: 4000, service: 'api (NestJS)' },
  { port: 8000, service: 'intelligence (FastAPI)' },
  {
    port: 5432,
    service: 'postgres (native)',
    inUseIsOk: 'expected if your native PostgreSQL is running',
  },
  { port: 5442, service: 'postgres (docker)' },
  { port: 5444, service: 'postgres (pglite fallback)' },
  { port: 3200, service: 'e2e web (Playwright run only)' },
  { port: 4100, service: 'e2e api (Playwright run only)' },
  { port: 5446, service: 'e2e postgres, in memory (Playwright run only)' },
  { port: 6380, service: 'redis (docker)' },
  { port: 1025, service: 'mailpit smtp' },
  { port: 8025, service: 'mailpit ui' },
];

const isFree = (port) =>
  new Promise((resolve) => {
    const srv = createServer();
    srv.once('error', () => resolve(false));
    srv.listen({ port, host: '0.0.0.0', exclusive: true }, () => srv.close(() => resolve(true)));
  });

let conflicts = 0;
for (const { port, service, inUseIsOk } of PORTS) {
  const free = await isFree(port);
  const status = free ? 'free' : inUseIsOk ? `in use (${inUseIsOk})` : 'IN USE';
  if (!free && !inUseIsOk) conflicts++;
  console.log(`${String(port).padEnd(6)} ${service.padEnd(28)} ${status}`);
}

if (conflicts) {
  console.log(`\n${conflicts} port(s) taken. If FinSight is already running that is expected;`);
  console.log(
    'otherwise another program is using them (Windows: `netstat -ano | findstr :<port>`).',
  );
  process.exitCode = 1;
} else {
  console.log('\nNo conflicts.');
}
