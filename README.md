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
- `WATCHED_REPOS` — optional comma-separated `owner/name` seed. The page can add repositories and pull requests even when this is empty.
- `GITHUB_WEBHOOK_SECRET` — shared secret used to verify `X-Hub-Signature-256`
- `GITHUB_TOKEN` — token used to read pull requests, push comment fixes, and resolve review threads
- `COPILOT_GITHUB_TOKEN` — Copilot SDK token. Falls back to `GH_TOKEN`, then `GITHUB_TOKEN`
- `COMMENT_LOOP_MAX_ROUNDS` (default `3`)
- `COPILOT_MODEL` (default `gpt-6.2-sol`). `auto` is rejected.
- `COPILOT_REASONING_EFFORT` (default `max`)
- `GITHUB_POLL_MS` (default `0`) — optional comment reconciliation interval
- `GITHUB_BOT_LOGIN` — ignore comments from this login
- `PR_FACTORY_GITHUB=fake` / `PR_FACTORY_COPILOT=fake` — local fakes for verification without live GitHub or Copilot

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

## Watching GitHub pull requests

`POST /api/webhooks/github` receives GitHub deliveries. The factory verifies `X-Hub-Signature-256` with HMAC-SHA256 and a constant-time compare, then records the delivery id so a repeated `X-GitHub-Delivery` cannot start the comment loop twice.

Watched events:

- `pull_request` — open, update, or close a watch run
- `pull_request_review_comment` and pull-request `issue_comment` — enqueue a comment
- `check_run` and `workflow_run` — record a failed GitHub Actions check and stop at the human gate
- `ping` — acknowledge webhook setup

A webhook is the primary intake because GitHub pushes comment and check events as they happen. Optional polling (`GITHUB_POLL_MS`) re-lists open pull request review comments for watched repositories. Use it only as reconciliation after a restart or a missed delivery; the webhook remains the live path.

Watch targets are added from the page by pasting a pull request URL (`https://github.com/owner/repo/pull/123`), a repository URL (`https://github.com/owner/repo`), or `owner/repo`. They are stored under `DATA_DIR` and survive a restart. A pull request URL watches that pull request. A repository URL watches that repository's pull requests. Events for anything that was not added do not start a comment loop. `WATCHED_REPOS` is only an optional seed.

## Comment loop

When a new comment arrives on a watched pull request, the factory:

1. Records the event on the run, including the comment, timestamp, and current step
2. Asks the Copilot SDK whether the comment is reasonable and in scope
3. If it is in scope, checks out the pull request branch, asks Copilot to change the code, pushes the commit to that branch, and marks the review thread resolved
4. Repeats until there are no pending comments, a comment needs a person, or `COMMENT_LOOP_MAX_ROUNDS` is reached

Out-of-scope, unreasonable, or ambiguous comments stop at the human gate. The factory does not change code for those comments. A failed check also stops at the human gate. Approving a watch run acknowledges the gate and resumes watching. Rejecting stops that watch run. The factory never merges a pull request.

The Copilot SDK integration uses `@microsoft/copilot-sdk` (`CopilotClient`, `createSession`, `sendAndWait`). Sessions pin `model: gpt-6.2-sol` and `inference.reasoningEffort: max`. There is no silent fallback to Auto. If a Copilot CLI process is started by the SDK, those same model and reasoning settings are required.

Each run records every received event and every loop round: current step, timestamps, the comment or check, the in-scope decision, and whether the run is blocked on a human. The flowchart page shows those records live over `GET /api/stream`.

## Secrets

Secrets are read only from the process environment. On Azure App Service that means application settings, optionally backed by Key Vault references. Do not put tokens in the repository, the page, or checked-in config.

- Store `GITHUB_TOKEN`, `GITHUB_WEBHOOK_SECRET`, and `COPILOT_GITHUB_TOKEN` as App Service application settings
- Prefer a Key Vault reference such as `@Microsoft.KeyVault(SecretUri=https://<vault>.vault.azure.net/secrets/github-token/)` when the host is already wired to Key Vault
- The process never logs secret values, never returns them from `/api/*`, and redacts them from recorded events, comments, and error messages
- Webhook requests with a missing or invalid signature are rejected before any run is created

Operator setup before the deployed site can watch real pull requests:

1. Set the application settings above. `WATCHED_REPOS` is optional; repositories and pull requests can be added from the page.
2. Point each watched repository webhook at `https://<app-host>/api/webhooks/github`
3. Use the same webhook secret stored in `GITHUB_WEBHOOK_SECRET`
4. Subscribe the webhook to pull requests, pull request review comments, issue comments, check runs, and workflow runs
5. Give the GitHub token permission to read pull requests, push to the pull request branch, and resolve review threads
6. Give the Copilot token access to Copilot for `gpt-6.2-sol`

## Tests

```bash
npm test
```
