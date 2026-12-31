import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { readFile, realpath } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { StorageMode } from '../src/storage/repository';
import { LedgerError, LedgerService } from './ledgerService';
import { isMode, SqliteStore } from './sqliteStore';

const loopback = '127.0.0.1';
const maxBodyBytes = 32 * 1024 * 1024;
const capabilities = { revisionEvents: true, serverBackup: true, mailSync: false, pdfImport: false, emlImport: false };

function expectedRevision(req: IncomingMessage) {
  const header = req.headers['x-expected-revision'];
  if (typeof header !== 'string' || !/^(0|[1-9]\d*)$/.test(header) || !Number.isSafeInteger(Number(header))) {
    throw new LedgerError(400, 'INVALID_REVISION');
  }
  return Number(header);
}

interface Access {
  dist?: string;
  readToken?: Buffer;
  writeToken?: Buffer;
}

function bearerHeader(value?: string) {
  const token = value?.trim() || undefined;
  return token ? Buffer.from(`Bearer ${token}`, 'utf8') : undefined;
}

function matchesBearer(header: Buffer, expected?: Buffer) {
  return expected !== undefined && header.byteLength === expected.byteLength && timingSafeEqual(header, expected);
}

function json(res: ServerResponse, data: unknown, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function body<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBodyBytes) throw new LedgerError(413, 'BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Never echo the request body or a parser error. */ }
  throw new LedgerError(400, 'INVALID_JSON');
}

function events(res: ServerResponse, service: LedgerService, mode: StorageMode) {
  const initial = { mode, revision: service.revision(mode) };
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform' });
  function sendRevision(event: typeof initial) {
    if (event.mode === mode) {
      res.write(`id: ${event.revision}\nevent: revision\ndata: ${JSON.stringify(event)}\n\n`);
    }
  }
  const unsubscribe = service.subscribeRevision(sendRevision);
  sendRevision(initial);
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 25000);
  res.once('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
}

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png',
  '.webp': 'image/webp', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.woff': 'font/woff',
};

async function serveSpa(res: ServerResponse, dist: string, pathname: string) {
  let path: string;
  try { path = decodeURIComponent(pathname); }
  catch { throw new LedgerError(400, 'INVALID_PATH'); }
  const asset = extname(path) ? path : '/index.html';
  const contentType = mime[extname(asset)];
  if (!contentType || asset.includes('\\') || asset.split('/').includes('..')) throw new LedgerError(404, 'NOT_FOUND');
  try {
    const root = await realpath(dist);
    const file = await realpath(join(root, asset));
    const local = relative(root, file);
    if (local.startsWith('..') || isAbsolute(local)) throw new Error('Invalid asset');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(data);
  } catch { throw new LedgerError(404, 'NOT_FOUND'); }
}

async function route(req: IncomingMessage, res: ServerResponse, service: LedgerService, { dist, readToken, writeToken }: Access) {
  // A loopback bind alone does not protect a local API against DNS rebinding or cross-site writes.
  const { host, origin } = req.headers;
  const port = req.socket.localPort === 80 ? '' : `:${req.socket.localPort}`;
  if ((host !== `${loopback}${port}` && host !== `localhost${port}`) || (origin !== undefined && origin !== `http://${host}`)) {
    throw new LedgerError(403, 'FORBIDDEN_ORIGIN');
  }
  if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new LedgerError(400, 'INVALID_PATH');
  const { pathname, searchParams } = new URL(req.url, `http://${host}`);
  const method = req.method;
  if (readToken || writeToken) {
    const header = Buffer.from(req.headers.authorization ?? '', 'utf8');
    const canWrite = matchesBearer(header, writeToken);
    const canRead = matchesBearer(header, readToken) || canWrite;
    if (((method === 'PUT' || method === 'POST') && !canWrite)
      || (method === 'GET' && /^\/api\/(v2|ledger)\//.test(pathname) && !canRead)) {
      throw new LedgerError(401, 'UNAUTHORIZED');
    }
  }
  if (method === 'GET' && pathname === '/api/health') {
    try {
      const revisions = { personal: service.revision('personal'), demo: service.revision('demo') };
      return json(res, { ok: true, ledgerOk: true, storage: 'sqlite', revisions, capabilities });
    } catch {
      return json(res, { ok: false, ledgerOk: false, storage: 'sqlite', capabilities }, 503);
    }
  }
  const ledger = /^\/api\/ledger\/([^/]+)(\/recovery)?$/.exec(pathname);
  if (ledger) {
    const mode = ledger[1];
    if (!isMode(mode)) throw new LedgerError(400, 'INVALID_MODE');
    if (ledger[2]) {
      if (method === 'GET') {
        const snapshot = service.readRecovery(mode);
        if (!snapshot) throw new LedgerError(404, 'NOT_FOUND');
        return json(res, snapshot);
      }
      if (method === 'PUT') {
        const revision = req.headers['x-expected-revision'] === undefined ? undefined : expectedRevision(req);
        service.writeRecovery(mode, await body(req), revision);
        return json(res, { ok: true });
      }
      throw new LedgerError(405, 'METHOD_NOT_ALLOWED');
    }
    if (method === 'GET') {
      const { revision, data } = service.readState(mode);
      res.setHeader('X-Ledger-Revision', revision);
      return json(res, data);
    }
    if (method === 'PUT') {
      const revision = expectedRevision(req);
      const requestId = req.headers['x-request-id'];
      if (typeof requestId !== 'string' || !requestId.trim()) throw new LedgerError(400, 'INVALID_COMMAND');
      const receipt = service.saveLedgerSnapshotCommand(mode, { expectedRevision: revision, requestId, data: await body(req) });
      res.setHeader('X-Ledger-Revision', receipt.revision);
      return json(res, receipt);
    }
    throw new LedgerError(405, 'METHOD_NOT_ALLOWED');
  }
  const v2 = /^\/api\/v2\/([^/]+)\/(.+)$/.exec(pathname);
  if (v2) {
    const [, mode, resource] = v2;
    if (!isMode(mode)) throw new LedgerError(400, 'INVALID_MODE');
    const today = searchParams.get('today') ?? undefined;
    switch (`${method} ${resource}`) {
      case 'GET today': return json(res, service.queryToday(mode, today));
      case 'GET facts': return json(res, service.queryFinancialFacts(mode, today));
      case 'GET repayments': return json(res, service.queryRepaymentOverview(mode, today));
      case 'GET fees': return json(res, service.queryFeeFindings(mode, today));
      case 'GET profile': return json(res, service.queryRedactedProfile(mode, today));
      case 'GET events': return events(res, service, mode);
      case 'POST backup': return json(res, service.createBackup(mode));
      case 'POST repayments/preview': return json(res, service.previewRepaymentCommand(mode, await body(req)));
      case 'POST repayments/commit': return json(res, service.commitRepaymentCommand(mode, await body(req)));
      case 'POST cards/fee-policy': return json(res, service.commitAnnualFeePolicyCommand(mode, await body(req)));
    }
  }
  if (dist && method === 'GET' && pathname !== '/api' && !pathname.startsWith('/api/')) return serveSpa(res, dist, pathname);
  throw new LedgerError(404, 'NOT_FOUND');
}

export async function startHttpServer(service: LedgerService, {
  port = 8787, distDir = resolve('dist'), serveStatic = process.env.SPENDLENS_DISABLE_SPA !== '1',
} = {}) {
  const access = {
    dist: serveStatic ? distDir : undefined,
    readToken: bearerHeader(process.env.SPENDLENS_READ_TOKEN),
    writeToken: bearerHeader(process.env.SPENDLENS_WRITE_TOKEN),
  };
  const server = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    route(req, res, service, access).catch(error => {
      if (res.headersSent) return res.destroy();
      if (error instanceof LedgerError) {
        if (error.currentRevision !== undefined) res.setHeader('X-Ledger-Revision', String(error.currentRevision));
        return json(res, { code: error.code, currentRevision: error.currentRevision }, error.status);
      }
      json(res, { code: 'INTERNAL_ERROR' }, 500);
    });
  });
  server.listen(port, loopback);
  await once(server, 'listening');
  return server;
}

async function main() {
  const local = process.env.LOCALAPPDATA ?? (process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
    : process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'));
  const store = new SqliteStore(process.env.LEDGER_DATA_DIR || join(local, 'SpendLens'));
  const server = await startHttpServer(new LedgerService(store), { port: Number(process.env.PORT ?? 8787) });
  const address = server.address();
  if (address && typeof address !== 'string') console.log(`SpendLens: http://${loopback}:${address.port}`);
  const stop = () => {
    server.close(() => store.close());
    server.closeAllConnections();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error('本地账本服务启动失败，请检查端口及数据目录。');
    process.exitCode = 1;
  });
}
