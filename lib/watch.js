import { randomUUID } from 'node:crypto';
import { redactValue, redactText } from './secrets.js';
import {
  extractComment,
  extractFailedCheck,
  extractPullRequest,
  parseWebhookPayload,
  repositoryFullName,
  verifyWebhookSignature,
} from './webhook.js';
import {
  blockWatchRun,
  finishWatchRun,
  resumeWatchRun,
  startWatchRun,
} from './watch-state.js';
import { isWatchedTarget, watchedRepoNames } from './watch-targets.js';

const MAX_DELIVERIES = 500;
const COMMENT_MONITORING_PAUSED = { ignored: true, reason: 'comment_monitoring_disabled' };

export function createWatchService({
  store,
  config,
  secrets,
  github,
  commentLoop,
  getWorkflowSettings,
  now = () => new Date().toISOString(),
  onChange = () => {},
  publicBaseUrl = () => 'http://localhost:3000',
  getWatchTargets = () => store.snapshot().watchTargets ?? [],
}) {
  const secretList = [secrets.githubToken, secrets.webhookSecret, secrets.copilotToken].filter(Boolean);

  function runLink(runId) {
    return `${publicBaseUrl()}/#${runId}`;
  }

  async function persist(mutator) {
    const result = await store.mutate(mutator);
    onChange();
    return result;
  }

  function findWatchRun(state, pr) {
    return state.runs.find((run) =>
      run.kind === 'watch'
      && run.pr?.repo?.toLowerCase() === pr.repo?.toLowerCase()
      && Number(run.pr?.number) === Number(pr.number)
      && run.status === 'running',
    ) ?? null;
  }

  async function ensureWatchRun(pr, { forComment = false } = {}) {
    const snapshot = store.snapshot();
    if (forComment && !getWorkflowSettings(snapshot).watchComments.enabled) return null;
    const existing = findWatchRun(snapshot, pr);
    if (existing) return existing;

    let details = pr;
    try {
      details = { ...pr, ...(await github.getPullRequest(pr)) };
    } catch {
      details = pr;
    }

    const id = randomUUID();
    const at = now();
    const run = startWatchRun({
      id,
      pr: {
        repo: details.repo,
        number: details.number,
        title: details.title || `PR #${details.number}`,
        url: details.url || `https://github.com/${details.repo}/pull/${details.number}`,
        headRef: details.headRef || null,
        headSha: details.headSha || null,
      },
      at,
      maxRounds: config.commentLoopMaxRounds,
    });

    return persist((state) => {
      if (forComment && !getWorkflowSettings(state).watchComments.enabled) return null;
      const raced = findWatchRun(state, pr);
      if (raced) return raced;
      state.runs.unshift(run);
      store.addEvent(state, {
        id: randomUUID(),
        type: 'watch_started',
        at,
        runId: run.id,
        pr: run.pr,
        step: run.currentStep,
        link: runLink(run.id),
      });
      return run;
    });
  }

  function rememberDelivery(state, deliveryId, record) {
    state.processedDeliveries = state.processedDeliveries || {};
    state.processedDeliveries[deliveryId] = record;
    const ids = Object.keys(state.processedDeliveries);
    if (ids.length > MAX_DELIVERIES) {
      const extra = ids
        .sort((a, b) => String(state.processedDeliveries[a].at).localeCompare(String(state.processedDeliveries[b].at)))
        .slice(0, ids.length - MAX_DELIVERIES);
      for (const id of extra) delete state.processedDeliveries[id];
    }
  }

  async function handleWebhook({ headers, rawBody }) {
    const signature = verifyWebhookSignature({
      rawBody,
      signatureHeader: headers['x-hub-signature-256'],
      secret: secrets.webhookSecret,
    });
    if (!signature.ok) {
      return { status: signature.status, body: { error: signature.error } };
    }

    const eventName = String(headers['x-github-event'] || '');
    const deliveryId = String(headers['x-github-delivery'] || '');
    if (!deliveryId) {
      return { status: 400, body: { error: 'Missing delivery id' } };
    }

    const duplicate = await persist((state) => {
      state.processedDeliveries = state.processedDeliveries || {};
      if (state.processedDeliveries[deliveryId]) {
        return { duplicate: true, record: state.processedDeliveries[deliveryId] };
      }
      rememberDelivery(state, deliveryId, {
        at: now(),
        event: eventName,
        status: 'processing',
      });
      return { duplicate: false };
    });

    if (duplicate.duplicate) {
      return {
        status: 200,
        body: {
          ok: true,
          duplicate: true,
          deliveryId,
        },
      };
    }

    try {
      if (eventName === 'ping') {
        await persist((state) => {
          rememberDelivery(state, deliveryId, { at: now(), event: eventName, status: 'accepted' });
          return true;
        });
        return { status: 200, body: { ok: true, event: 'ping' } };
      }

      let payload;
      try {
        payload = parseWebhookPayload(rawBody);
      } catch (error) {
        await persist((state) => {
          delete state.processedDeliveries[deliveryId];
          return true;
        });
        return { status: error.status || 400, body: { error: error.message } };
      }

      const repo = repositoryFullName(payload).toLowerCase();
      const pull = extractPullRequest(payload, eventName);
      const targets = getWatchTargets();
      if (targets.length === 0) {
        await persist((state) => {
          rememberDelivery(state, deliveryId, { at: now(), event: eventName, status: 'ignored' });
          return true;
        });
        return { status: 202, body: { ok: true, ignored: true, reason: 'no_watched_targets' } };
      }
      if (!repo || !isWatchedTarget(targets, { repo, number: pull?.number })) {
        await persist((state) => {
          rememberDelivery(state, deliveryId, { at: now(), event: eventName, status: 'ignored' });
          return true;
        });
        return { status: 202, body: { ok: true, ignored: true, reason: 'target_not_watched' } };
      }

      const result = await ingestEvent({
        eventName,
        deliveryId,
        payload,
        source: 'webhook',
      });
      await persist((state) => {
        rememberDelivery(state, deliveryId, {
          at: now(),
          event: eventName,
          status: result.ignored ? 'ignored' : 'accepted',
        });
        return true;
      });
      return { status: 202, body: { ok: true, ...result } };
    } catch (error) {
      await persist((state) => {
        delete state.processedDeliveries?.[deliveryId];
        return true;
      });
      throw error;
    }
  }

  async function ingestEvent({ eventName, deliveryId, payload, source }) {
    const pr = extractPullRequest(payload, eventName);
    const comment = extractComment(payload, eventName);
    const failedCheck = extractFailedCheck(payload, eventName);
    const at = now();

    if (!pr) {
      return { ignored: true, reason: 'no_pull_request' };
    }
    const forComment = eventName === 'pull_request_review_comment' || eventName === 'issue_comment';
    const run = await ensureWatchRun(pr, { forComment });
    if (!run) return COMMENT_MONITORING_PAUSED;
    const handleComment = comment && !shouldIgnoreComment(comment);
    const recorded = redactValue({
      id: randomUUID(),
      type: 'github_event',
      at,
      source,
      deliveryId,
      event: eventName,
      action: payload.action || null,
      runId: run.id,
      pr: {
        repo: pr.repo,
        number: pr.number,
        title: pr.title,
        url: pr.url,
      },
      comment: comment
        ? {
            id: comment.id,
            kind: comment.kind,
            author: comment.author,
            body: redactText(comment.body, secretList),
            url: comment.url,
            path: comment.path,
          }
        : null,
      check: failedCheck,
      step: run.currentStep,
      blockedOnHuman: run.blockedOnHuman,
    }, secretList);

    const ignored = await persist((state) => {
      if (forComment && !getWorkflowSettings(state).watchComments.enabled) return COMMENT_MONITORING_PAUSED;
      if (source === 'poll' && state.processedDeliveries?.[deliveryId]) {
        return { ignored: true, reason: 'duplicate' };
      }
      const current = state.runs.find((item) => item.id === run.id);
      if (!current) return { ignored: true, reason: 'watch_run_not_found' };
      current.pr = {
        ...current.pr,
        title: pr.title || current.pr.title,
        url: pr.url || current.pr.url,
        headRef: pr.headRef || current.pr.headRef,
        headSha: pr.headSha || current.pr.headSha,
      };
      current.events = [...(current.events ?? []), recorded];
      current.updatedAt = at;
      store.addEvent(state, recorded);

      if (handleComment) {
        const already = (current.processedCommentIds ?? []).includes(comment.id)
          || (current.pendingComments ?? []).some((item) => item.id === comment.id);
        if (!already) {
          current.pendingComments = [...(current.pendingComments ?? []), {
            ...comment,
            body: redactText(comment.body, secretList),
          }];
        }
      }
      if (source === 'poll') {
        rememberDelivery(state, deliveryId, { at, event: 'poll_review_comment', status: 'accepted' });
      }
      return null;
    });
    if (ignored) return ignored;

    if (payload.action === 'closed' && eventName === 'pull_request') {
      await persist((state) => {
        const current = state.runs.find((item) => item.id === run.id);
        if (!current) return null;
        Object.assign(current, finishWatchRun(current, {
          at: now(),
          note: 'Pull request closed. This factory does not merge pull requests.',
        }));
        return current;
      });
      return { runId: run.id, closed: true };
    }

    if (failedCheck) {
      await persist((state) => {
        const current = state.runs.find((item) => item.id === run.id);
        if (!current || current.blockedOnHuman) return current;
        Object.assign(current, blockWatchRun(current, {
          at: now(),
          decisionNeeded: `GitHub Actions check "${failedCheck.name}" ${failedCheck.conclusion}. Review the failure before more automated work.`,
        }));
        store.addEvent(state, {
          id: randomUUID(),
          type: 'blocked_on_human',
          at: current.blockedAt,
          runId: current.id,
          pr: current.pr,
          step: current.currentStep,
          decisionNeeded: current.decisionNeeded,
          check: failedCheck,
          link: runLink(current.id),
        });
        return current;
      });
      return { runId: run.id, checkFailed: true };
    }

    if (handleComment) {
      const latest = store.getRun(run.id);
      if (latest && !latest.blockedOnHuman) {
        scheduleCommentLoop(run.id);
      }
    }

    return { runId: run.id, commentId: comment?.id ?? null };
  }

  function shouldIgnoreComment(comment) {
    if (!comment?.body?.trim()) return true;
    if (config.botLogin && comment.author?.toLowerCase() === config.botLogin.toLowerCase()) return true;
    if (comment.body.startsWith('PR Factory addressed this comment')) return true;
    return false;
  }

  function scheduleCommentLoop(runId) {
    queueMicrotask(() => {
      commentLoop.runLoop(runId).catch((error) => {
        console.error('comment loop failed:', redactText(error.message, secretList));
      });
    });
  }

  function resumeCommentMonitoring() {
    for (const run of store.listRuns()) {
      if (run.kind === 'watch' && run.status === 'running' && !run.blockedOnHuman && run.pendingComments?.length) {
        scheduleCommentLoop(run.id);
      }
    }
  }

  async function decideWatchRun(runId, decision) {
    const outcome = await persist((state) => {
      const current = state.runs.find((item) => item.id === runId);
      if (!current || current.kind !== 'watch') {
        const error = new Error('Run not found');
        error.status = 404;
        throw error;
      }
      if (current.approval?.decision === decision && !current.blockedOnHuman) {
        return { run: current, idempotent: true };
      }
      if (!current.blockedOnHuman) {
        const error = new Error('Run is not waiting for a human decision');
        error.status = 409;
        throw error;
      }
      const at = now();
      current.approval = { decision, at };
      if (decision === 'approve') {
        Object.assign(current, resumeWatchRun(current, {
          at,
          note: 'Human acknowledged the gate. Watching resumed. This factory does not merge pull requests.',
        }));
        store.addEvent(state, {
          id: randomUUID(),
          type: 'human_approved',
          at,
          runId: current.id,
          pr: current.pr,
          step: 'awaiting_approval',
          decision,
          link: runLink(current.id),
        });
      } else {
        current.blockedOnHuman = false;
        current.decisionNeeded = null;
        current.currentStep = 'rejected';
        current.status = 'rejected';
        current.history = [
          ...current.history.map((entry, index) => (
            index === current.history.length - 1 && entry.exitedAt == null
              ? { ...entry, exitedAt: at }
              : entry
          )),
          { step: 'rejected', enteredAt: at, exitedAt: at, note: 'Human stopped this watch run.' },
        ];
        current.updatedAt = at;
        store.addEvent(state, {
          id: randomUUID(),
          type: 'human_rejected',
          at,
          runId: current.id,
          pr: current.pr,
          step: 'awaiting_approval',
          decision,
          link: runLink(current.id),
        });
      }
      return { run: current, idempotent: false };
    });

    if (decision === 'approve' && !outcome.idempotent) {
      scheduleCommentLoop(runId);
    }
    return outcome;
  }

  async function pollOnce() {
    if (!config.githubPollMs || !getWorkflowSettings().watchComments.enabled) return;
    const targets = getWatchTargets();
    if (targets.length === 0) return;
    const repoWatches = watchedRepoNames(targets.filter((target) => target.kind === 'repo'));
    const pullWatches = targets.filter((target) => target.kind === 'pull');
    const reposToList = [...new Set([...repoWatches, ...pullWatches.map((target) => target.repo)])];
    for (const repo of reposToList) {
      if (!getWorkflowSettings().watchComments.enabled) return;
      let pulls = [];
      try {
        pulls = await github.listOpenPullRequests(repo);
      } catch (error) {
        console.error('poll failed:', redactText(error.message, secretList));
        continue;
      }
      for (const pr of pulls) {
        if (!isWatchedTarget(targets, { repo, number: pr.number })) continue;
        if (!getWorkflowSettings().watchComments.enabled) return;
        let comments = [];
        try {
          comments = await github.listReviewComments(pr);
        } catch (error) {
          console.error('poll comments failed:', redactText(error.message, secretList));
          continue;
        }
        for (const comment of comments) {
          const deliveryId = `poll:comment:${repo}:${pr.number}:${comment.id}`;
          const snapshot = store.snapshot();
          if (!getWorkflowSettings(snapshot).watchComments.enabled) return;
          if (snapshot.processedDeliveries?.[deliveryId]) continue;
          const result = await ingestEvent({
            eventName: 'pull_request_review_comment',
            deliveryId,
            source: 'poll',
            payload: {
              action: 'created',
              repository: { full_name: repo },
              pull_request: {
                number: pr.number,
                title: pr.title,
                html_url: pr.url,
                head: { ref: pr.headRef, sha: pr.headSha },
              },
              comment: {
                id: comment.id,
                node_id: comment.nodeId,
                body: comment.body,
                html_url: comment.url,
                path: comment.path,
                in_reply_to_id: comment.inReplyToId,
                user: { login: comment.author },
              },
            },
          });
          if (result === COMMENT_MONITORING_PAUSED) return;
        }
      }
    }
  }

  function startPolling() {
    if (!config.githubPollMs) return () => {};
    const timer = setInterval(() => {
      pollOnce().catch((error) => {
        console.error('poll failed:', redactText(error.message, secretList));
      });
    }, config.githubPollMs);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  return {
    handleWebhook,
    ingestEvent,
    decideWatchRun,
    pollOnce,
    startPolling,
    ensureWatchRun,
    resumeCommentMonitoring,
  };
}
