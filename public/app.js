const runsEl = document.getElementById('runs');
const emptyEl = document.getElementById('empty');
const countEl = document.getElementById('run-count');
const liveEl = document.getElementById('live-status');
const bannerEl = document.getElementById('blocked-banner');
const startBtn = document.getElementById('start-demo');

const STEP_LABELS = {
  pickup: 'Pick up work',
  implement: 'Implement',
  review: 'Review',
  awaiting_approval: 'Wait for human approval',
  finish: 'Finish',
  rejected: 'Rejected',
};

function formatTime(value) {
  if (!value) return 'in progress';
  return new Date(value).toLocaleString();
}

function setLive(state, text) {
  liveEl.dataset.state = state;
  liveEl.textContent = text;
}

function renderBanner(blocked) {
  if (!blocked.length) {
    bannerEl.classList.add('hidden');
    bannerEl.innerHTML = '';
    return;
  }
  bannerEl.classList.remove('hidden');
  bannerEl.innerHTML = `
    <h2>${blocked.length} run${blocked.length === 1 ? '' : 's'} waiting for a human</h2>
    <ul>
      ${blocked
        .map(
          (item) => `
            <li>
              <a href="#${item.runId}">${item.pr.repo}#${item.pr.number}</a>
              · step ${STEP_LABELS[item.step] || item.step}
              · decision needed: ${item.decisionNeeded}
            </li>
          `,
        )
        .join('')}
    </ul>
  `;
}

function runClass(run) {
  if (run.blockedOnHuman) return 'run blocked';
  if (run.status === 'finished') return 'run finished';
  if (run.status === 'rejected') return 'run rejected';
  return 'run';
}

function statusBadge(run) {
  if (run.blockedOnHuman) {
    return '<span class="badge wait">Waiting for approval</span>';
  }
  if (run.status === 'finished') {
    return '<span class="badge ok">Finished</span>';
  }
  if (run.status === 'rejected') {
    return '<span class="badge bad">Rejected</span>';
  }
  return '<span class="badge">In progress</span>';
}

function renderHistory(run) {
  return `
    <ol class="history">
      ${run.history
        .map(
          (entry) => `
            <li>
              <div>
                <strong>${STEP_LABELS[entry.step] || entry.step}</strong>
                <div>${formatTime(entry.enteredAt)}</div>
              </div>
              <div>
                <div>Exited: ${entry.exitedAt ? formatTime(entry.exitedAt) : 'still here'}</div>
                ${entry.note ? `<div class="note">${entry.note}</div>` : ''}
              </div>
            </li>
          `,
        )
        .join('')}
    </ol>
  `;
}

function renderRun(run) {
  const decision = run.blockedOnHuman
    ? `
      <div class="decision">
        <p><strong>Waiting for approval.</strong> Decision needed: ${run.decisionNeeded}</p>
        <div class="actions">
          <button type="button" data-approve="${run.id}">Approve</button>
          <button type="button" class="danger" data-reject="${run.id}">Reject</button>
        </div>
      </div>
    `
    : '';

  const approval = run.approval
    ? `<p class="meta">Human ${run.approval.decision} recorded at ${formatTime(run.approval.at)}</p>`
    : '';

  return `
    <article class="${runClass(run)}" id="${run.id}">
      <div class="run-head">
        <div>
          <h3>${run.pr.repo}#${run.pr.number}</h3>
          <p class="meta">${run.pr.title}</p>
          <p class="meta">Current step: ${STEP_LABELS[run.currentStep] || run.currentStep}</p>
          <p class="meta">Blocked on human: ${run.blockedOnHuman ? 'yes' : 'no'}</p>
          ${approval}
        </div>
        <div class="badges">
          ${statusBadge(run)}
          <span class="badge">${STEP_LABELS[run.currentStep] || run.currentStep}</span>
        </div>
      </div>
      ${decision}
      ${renderHistory(run)}
    </article>
  `;
}

function render(snapshot) {
  const runs = snapshot.runs || [];
  const blocked = snapshot.blocked || [];
  countEl.textContent = `${runs.length} run${runs.length === 1 ? '' : 's'}`;
  emptyEl.style.display = runs.length ? 'none' : 'block';
  runsEl.innerHTML = runs.map(renderRun).join('');
  renderBanner(blocked);
}

async function decide(runId, decision) {
  const response = await fetch(`/api/runs/${runId}/${decision}`, { method: 'POST' });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    alert(body.error || `Could not ${decision} run`);
  }
}

runsEl.addEventListener('click', (event) => {
  const approveId = event.target.dataset?.approve;
  const rejectId = event.target.dataset?.reject;
  if (approveId) decide(approveId, 'approve');
  if (rejectId) decide(rejectId, 'reject');
});

startBtn.addEventListener('click', async () => {
  startBtn.disabled = true;
  try {
    const response = await fetch('/api/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ demo: true }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      alert(body.error || 'Could not start demo run');
    }
  } finally {
    startBtn.disabled = false;
  }
});

function connect() {
  const source = new EventSource('/api/stream');
  source.onopen = () => setLive('live', 'Live · server-sent events');
  source.onerror = () => setLive('error', 'Live updates interrupted · retrying');
  source.onmessage = (event) => {
    setLive('live', 'Live · server-sent events');
    render(JSON.parse(event.data));
  };
}

connect();
