# PR Factory

Automated PR implementation and review factory with live step status and a human approval gate.

This system never merges a pull request.

## Run locally

```bash
npm start
```

`npm start` builds the React page, then serves it with the API on [http://localhost:3000](http://localhost:3000). Click **Start demo run**, or:

```bash
npm run demo
```

The demo flow stays on this machine. It does not clone or change other repositories.

Optional environment variables:

- `PORT` (default `3000`)
- `DEMO_STEP_MS` (default `1500`) — delay for each demo step
- `DATA_DIR` (default `./data`)

## How the steps work

Each run is an explicit state machine. Only these transitions are legal:

1. `pickup` → `implement`
2. `implement` → `review`
3. `review` → `awaiting_approval`
4. `awaiting_approval` → `finish` after a human approves
5. `awaiting_approval` → `rejected` after a human rejects

Any other jump throws. The orchestrator cannot skip the human gate.

Each run records:

- current step
- timestamps for every step entry and exit
- whether it is blocked on a human
- the decision needed while blocked

The page shows each run as a flowchart and updates live over server-sent events (`GET /api/stream`). Completed, current, waiting, and rejected steps are marked separately. **View timestamps** opens the recorded step history.

The page is a Vite + React app in a dark theme. UI controls use shadcn/ui. The flowchart uses React Flow (`@xyflow/react`).

Step work is done by pluggable runners (`pickup`, `implement`, `review`, `finish`). The built-in demo runners simulate that work locally so the full flow can be verified without touching other repositories.

## How approval works

After review, the run enters `awaiting_approval` and stops. It stays there until a person decides.

- Page: **Approve** or **Reject** on a blocked run
- API: `POST /api/runs/:id/approve` or `POST /api/runs/:id/reject`

Approval is idempotent: a second approve returns the original decision and timestamp. The run continues to `finish` only after approval. Finish records completion. It does not merge.

## Human-needed signal

An outside watcher can poll:

- `GET /api/blocked` — runs currently waiting on a human, including PR, step, decision needed, and link
- `GET /api/events?type=blocked_on_human` — persisted event log
- `data/events.jsonl` — the same events on disk

This factory does not send Slack, email, or any other external notification.

## Tests

```bash
npm test
```
