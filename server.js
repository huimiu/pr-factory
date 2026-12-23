import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './lib/store.js';
import { createDemoRunners } from './lib/runners.js';
import { createOrchestrator } from './lib/orchestrator.js';
import { STEP_LABELS, STEPS } from './lib/state-machine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DEMO_STEP_MS = Number(process.env.DEMO_STEP_MS ?? 1500);
const DIST_DIR = path.join(__dirname, 'dist');

const store = createStore({ dataDir: DATA_DIR });
const sseClients = new Set();

function publicBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/$/, '');
  const host = req?.headers?.host || `localhost:${PORT}`;
  return `http://${host}`;
}

let latestBaseUrl = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;

const orchestrator = createOrchestrator({
  store,
  runners: createDemoRunners({ delayMs: DEMO_STEP_MS }),
  publicBaseUrl: () => latestBaseUrl,
  onChange: (snapshot) => {
    broadcast(snapshot);
  },
});

function json(res, status, body) {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        error.status = 400;
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function snapshotPayload() {
  const state = store.snapshot();
  return {
    runs: state.runs,
    blocked: orchestrator.listBlocked(),
    steps: STEPS,
    stepLabels: STEP_LABELS,
    generatedAt: new Date().toISOString(),
  };
}

function broadcast() {
  const payload = `data: ${JSON.stringify(snapshotPayload())}\n\n`;
  for (const client of sseClients) {
    client.write(payload);
  }
}

function contentType(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filePath.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (filePath.endsWith('.svg')) return 'image/svg+xml';
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
  if (filePath.endsWith('.woff2')) return 'font/woff2';
  if (filePath.endsWith('.map')) return 'application/json; charset=utf-8';
  return 'application/octet-stream';
}

function serveStatic(req, res, urlPath) {
  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Frontend build missing. Run npm run build.');
    return;
  }

  const relative = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = path.normalize(path.join(DIST_DIR, relative));
  if (!filePath.startsWith(DIST_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  const exists = fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  const target = exists ? filePath : path.join(DIST_DIR, 'index.html');
  if (!fs.existsSync(target)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': contentType(target) });
  fs.createReadStream(target).pipe(res);
}

async function handleApi(req, res, url) {
  latestBaseUrl = publicBaseUrl(req);

  if (req.method === 'GET' && url.pathname === '/api/health') {
    json(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/runs') {
    json(res, 200, snapshotPayload());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/blocked') {
    json(res, 200, {
      blocked: orchestrator.listBlocked(),
      generatedAt: new Date().toISOString(),
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/events') {
    const type = url.searchParams.get('type');
    const events = store.listEvents().filter((event) => (type ? event.type === type : true));
    json(res, 200, { events });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify(snapshotPayload())}\n\n`);
    sseClients.add(res);
    req.on('close', () => {
      sseClients.delete(res);
    });
    return;
  }

  const runMatch = url.pathname.match(/^\/api\/runs\/([^/]+)$/);
  if (req.method === 'GET' && runMatch) {
    const run = store.getRun(runMatch[1]);
    if (!run) {
      json(res, 404, { error: 'Run not found' });
      return;
    }
    json(res, 200, { run });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/runs') {
    const body = await readBody(req);
    const run = await orchestrator.createRun({
      demo: body.demo !== false && !body.pr,
      pr: body.pr,
    });
    json(res, 201, { run });
    return;
  }

  const decisionMatch = url.pathname.match(/^\/api\/runs\/([^/]+)\/(approve|reject)$/);
  if (req.method === 'POST' && decisionMatch) {
    const [, runId, decision] = decisionMatch;
    const outcome = await orchestrator.decide(runId, decision);
    json(res, 200, outcome);
    return;
  }

  json(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (req.method === 'GET') {
      serveStatic(req, res, url.pathname);
      return;
    }
    json(res, 405, { error: 'Method not allowed' });
  } catch (error) {
    const status = error.status || 500;
    json(res, status, { error: error.message || 'Internal error' });
  }
});

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  server.listen(PORT, HOST, () => {
    latestBaseUrl = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;
    console.log(`PR factory listening on http://localhost:${PORT}`);
    console.log('This system never merges pull requests.');
  });
}

export { server, store, orchestrator };
