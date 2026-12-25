import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore } from './lib/store.js';
import { createDemoRunners } from './lib/runners.js';
import { createOrchestrator } from './lib/orchestrator.js';
import { STEP_LABELS, STEPS } from './lib/state-machine.js';
import { defaultWorkflowSettings, loadConfig, parseWorkflowSettings, publicConfig, REASONING_EFFORTS } from './lib/config.js';
import { loadSecrets, redactValue, safeErrorMessage, secretValues } from './lib/secrets.js';
import { createGitHubClient } from './lib/github-client.js';
import { createFakeGitHubClient } from './lib/fake-github.js';
import { createCopilotAgent } from './lib/copilot-agent.js';
import { createFakeCopilotAgent } from './lib/fake-copilot.js';
import { createCommentLoop } from './lib/comment-loop.js';
import { createWatchService } from './lib/watch.js';
import { WATCH_STEP_LABELS, WATCH_STEPS } from './lib/watch-state.js';
import { createWatchTargetStore } from './lib/watch-targets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DEMO_STEP_MS = Number(process.env.DEMO_STEP_MS ?? 1500);
const DIST_DIR = path.join(__dirname, 'dist');

const secrets = loadSecrets();
const secretList = secretValues(secrets);
const config = loadConfig();
const store = createStore({ dataDir: DATA_DIR });
const workflowDefaults = defaultWorkflowSettings(config);
const getWorkflowSettings = (state = store.snapshot()) => state.workflowSettings ?? workflowDefaults;
const watchTargets = createWatchTargetStore({
  store,
  seedRepos: config.watchedRepos,
});
const sseClients = new Set();

function publicBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/$/, '');
  const host = req?.headers?.host || `localhost:${PORT}`;
  return `http://${host}`;
}

let latestBaseUrl = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;

const github = config.githubClient === 'fake'
  ? createFakeGitHubClient({ dataDir: DATA_DIR })
  : createGitHubClient({ token: secrets.githubToken, dataDir: DATA_DIR, secrets: secretList });

const copilot = config.copilotAgent === 'fake'
  ? createFakeCopilotAgent()
  : createCopilotAgent({
      token: secrets.copilotToken,
      secrets: secretList,
    });

let watch;

const commentLoop = createCommentLoop({
  store,
  github,
  copilot,
  getWorkflowSettings,
  secrets: secretList,
  onChange: () => broadcast(),
  runLink: (runId) => `${latestBaseUrl}/#${runId}`,
});

watch = createWatchService({
  store,
  config,
  secrets,
  github,
  commentLoop,
  getWorkflowSettings,
  publicBaseUrl: () => latestBaseUrl,
  onChange: () => broadcast(),
  getWatchTargets: () => watchTargets.list(),
});

const orchestrator = createOrchestrator({
  store,
  runners: createDemoRunners({ delayMs: DEMO_STEP_MS }),
  publicBaseUrl: () => latestBaseUrl,
  watch,
  onChange: () => {
    broadcast();
  },
});

function json(res, status, body) {
  const payload = JSON.stringify(redactValue(body, secretList), null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readRawBody(req, { limit = 1_000_000 } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      if (size > limit) return;
      size += chunk.length;
      if (size > limit) {
        const error = new Error('Request body is too large');
        error.status = 413;
        reject(error);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (size <= limit) resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

async function readBody(req, { limit = Infinity } = {}) {
  const rawBody = await readRawBody(req, { limit });
  if (!rawBody.length) return {};
  try {
    return JSON.parse(rawBody.toString('utf8'));
  } catch (cause) {
    throw Object.assign(new Error('Request body must be valid JSON', { cause }), { status: 400 });
  }
}

function snapshotPayload() {
  const state = store.snapshot();
  return redactValue({
    runs: state.runs,
    blocked: orchestrator.listBlocked(),
    steps: STEPS,
    stepLabels: STEP_LABELS,
    watchSteps: WATCH_STEPS,
    watchStepLabels: WATCH_STEP_LABELS,
    config: {
      ...publicConfig(config, secrets),
      watchedRepos: [...new Set((state.watchTargets ?? []).map((target) => target.repo))],
    },
    watchTargets: state.watchTargets ?? [],
    workflowSettings: getWorkflowSettings(state),
    generatedAt: new Date().toISOString(),
  }, secretList);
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
    json(res, 200, {
      ok: true,
      config: {
        ...publicConfig(config, secrets),
        watchedRepos: [...new Set(watchTargets.list().map((target) => target.repo))],
      },
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/watch-targets') {
    json(res, 200, { targets: watchTargets.list() });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/workflow-settings') {
    json(res, 200, { settings: getWorkflowSettings(), reasoningEfforts: REASONING_EFFORTS });
    return;
  }

  if (req.method === 'PUT' && url.pathname === '/api/workflow-settings') {
    const settings = parseWorkflowSettings(await readBody(req, { limit: 4096 }), secretList);
    const resumed = await store.mutate((state) => {
      const wasWatching = getWorkflowSettings(state).watchComments.enabled;
      state.workflowSettings = settings;
      return !wasWatching && settings.watchComments.enabled;
    });
    broadcast();
    if (resumed) watch.resumeCommentMonitoring();
    json(res, 200, { settings, reasoningEfforts: REASONING_EFFORTS });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/workflow-models') {
    const models = config.copilotAgent === 'fake'
      ? [{ id: config.copilotModel, name: config.copilotModel, reasoningEfforts: REASONING_EFFORTS }]
      : await copilot.listModels();
    json(res, 200, { models });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/watch-targets') {
    const body = await readBody(req);
    const added = await watchTargets.add(body.url ?? body.input ?? '');
    let run = null;
    if (added.target.kind === 'pull') {
      run = await watch.ensureWatchRun({
        repo: added.target.repo,
        number: added.target.number,
        title: `PR #${added.target.number}`,
        url: added.target.url,
      });
    }
    broadcast();
    json(res, added.created ? 201 : 200, { target: added.target, created: added.created, run });
    return;
  }

  const targetMatch = url.pathname.match(/^\/api\/watch-targets\/([^/]+)$/);
  if (req.method === 'DELETE' && targetMatch) {
    const removed = await watchTargets.remove(targetMatch[1]);
    broadcast();
    json(res, 200, { target: removed });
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

  if (req.method === 'POST' && url.pathname === '/api/webhooks/github') {
    const rawBody = await readRawBody(req);
    const result = await watch.handleWebhook({
      headers: req.headers,
      rawBody,
    });
    json(res, result.status, result.body);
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
    const { implement, review } = getWorkflowSettings();
    const run = await orchestrator.createRun({
      demo: body.demo !== false && !body.pr,
      pr: body.pr,
      skippedSteps: [
        ...(implement.enabled ? [] : ['implement']),
        ...(review ? [] : ['review']),
      ],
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
    json(res, status, { error: safeErrorMessage(error, secretList) });
  }
});

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  watchTargets.seed()
    .then(() => {
      watch.startPolling();
      server.listen(PORT, HOST, () => {
        latestBaseUrl = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;
        console.log(`PR factory listening on http://localhost:${PORT}`);
        console.log('This system never merges pull requests.');
      });
    })
    .catch((error) => {
      console.error('failed to seed watch targets:', safeErrorMessage(error, secretList));
      process.exit(1);
    });
}

export { server, store, orchestrator, watch, watchTargets };
