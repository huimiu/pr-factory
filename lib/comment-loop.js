import { randomUUID } from 'node:crypto';
import { redactText, safeErrorMessage } from './secrets.js';
import { blockWatchRun, enterWatchStep } from './watch-state.js';

export function createCommentLoop({
  store,
  github,
  copilot,
  getWorkflowSettings,
  now = () => new Date().toISOString(),
  secrets = [],
  onChange = () => {},
  runLink = (id) => `#${id}`,
}) {
  const looping = new Set();

  async function persist(mutator) {
    const result = await store.mutate(mutator);
    onChange();
    return result;
  }

  function nextPending(run) {
    return (run.pendingComments ?? []).find((comment) => !(run.processedCommentIds ?? []).includes(comment.id)) ?? null;
  }

  async function runLoop(runId) {
    if (looping.has(runId)) return store.getRun(runId);
    looping.add(runId);
    try {
      while (true) {
        const snapshot = store.snapshot();
        const run = snapshot.runs.find((item) => item.id === runId) ?? null;
        if (!run || run.kind !== 'watch') return run;
        if (run.blockedOnHuman || run.status !== 'running') return run;

        const watching = getWorkflowSettings(snapshot).watchComments.enabled;
        const comment = watching ? nextPending(run) : null;
        if (!comment) {
          if (run.currentStep !== 'comment_loop') return run;
          await persist((state) => {
            const current = state.runs.find((item) => item.id === runId);
            if (current?.currentStep !== 'comment_loop') return;
            const enabled = getWorkflowSettings(state).watchComments.enabled;
            if (enabled && nextPending(current)) return;
            Object.assign(current, enterWatchStep(current, 'watching', {
              at: now(),
              note: enabled
                ? 'Comment loop finished. Watching for the next pull request event.'
                : 'PR comment monitoring is paused.',
            }));
            current.commentLoop.status = current.commentLoop.rounds.some((round) => round.action === 'resolved')
              ? 'resolved'
              : current.commentLoop.status === 'running'
                ? 'idle'
                : current.commentLoop.status;
          });
          continue;
        }

        if ((run.commentLoop?.roundsCompleted ?? 0) >= (run.commentLoop?.maxRounds ?? 3)) {
          await persist((state) => {
            const current = state.runs.find((item) => item.id === runId);
            if (!current || current.blockedOnHuman || current.status !== 'running'
              || !getWorkflowSettings(state).watchComments.enabled) return;
            Object.assign(current, blockWatchRun(current, {
              at: now(),
              decisionNeeded: 'Comment loop reached the round limit. Review remaining comments before more code changes.',
            }));
            current.commentLoop.status = 'limit_reached';
            store.addEvent(state, {
              id: randomUUID(),
              type: 'blocked_on_human',
              at: current.blockedAt,
              runId: current.id,
              pr: current.pr,
              step: current.currentStep,
              decisionNeeded: current.decisionNeeded,
              link: runLink(current.id),
            });
          });
          continue;
        }

        await processOneComment(runId, comment);
      }
    } finally {
      looping.delete(runId);
    }
  }

  async function processOneComment(runId, comment) {
    const started = await persist((state) => {
      const current = state.runs.find((item) => item.id === runId);
      const settings = getWorkflowSettings(state);
      if (!current || current.blockedOnHuman || current.status !== 'running' || !settings.watchComments.enabled) {
        return null;
      }
      const startedAt = now();
      const roundNumber = current.commentLoop.roundsCompleted + 1;
      if (current.currentStep !== 'comment_loop') {
        Object.assign(current, enterWatchStep(current, 'comment_loop', {
          at: startedAt,
          note: `Judging comment ${comment.id}.`,
        }));
      }
      current.commentLoop.status = 'running';
      current.commentLoop.rounds.push({
        round: roundNumber,
        startedAt,
        finishedAt: null,
        currentStep: 'comment_loop',
        comment: publicComment(comment, secrets),
        decision: null,
        action: 'judging',
        blockedOnHuman: false,
        note: null,
      });
      current.updatedAt = startedAt;
      store.addEvent(state, {
        id: randomUUID(),
        type: 'comment_loop_round_started',
        at: startedAt,
        runId: current.id,
        pr: current.pr,
        step: current.currentStep,
        round: roundNumber,
        comment: publicComment(comment, secrets),
        blockedOnHuman: false,
        link: runLink(current.id),
      });
      return { settings, roundNumber, pr: current.pr };
    });
    if (!started) return;
    const { settings, roundNumber, pr } = started;

    let decision;
    try {
      decision = await copilot.judgeComment({
        comment,
        pr,
        modelSettings: settings.watchComments,
      });
    } catch (error) {
      decision = {
        inScope: false,
        reasonable: false,
        ambiguous: true,
        reason: safeErrorMessage(error, secrets),
      };
    }

    const needsHuman = !decision.inScope || !decision.reasonable || decision.ambiguous;
    if (needsHuman || !settings.implement.enabled) {
      const decisionNeeded = !needsHuman
        ? 'Automatic implementation is disabled. Review the in-scope comment and make the change manually.'
        : decision.ambiguous
          ? 'This comment is ambiguous. Decide whether it is in scope before any code change.'
          : 'This comment is out of scope or needs a person. No code was changed.';
      await persist((state) => {
        const current = state.runs.find((item) => item.id === runId);
        if (!current) return null;
        const finishedAt = now();
        const round = current.commentLoop.rounds.at(-1);
        round.finishedAt = finishedAt;
        round.decision = decision;
        round.action = 'human_gate';
        round.blockedOnHuman = true;
        round.note = needsHuman ? decision.reason : decisionNeeded;
        current.processedCommentIds = [...new Set([...(current.processedCommentIds ?? []), comment.id])];
        current.pendingComments = (current.pendingComments ?? []).filter((item) => item.id !== comment.id);
        current.commentLoop.roundsCompleted = roundNumber;
        Object.assign(current, blockWatchRun(current, {
          at: finishedAt,
          decisionNeeded,
        }));
        store.addEvent(state, {
          id: randomUUID(),
          type: 'comment_loop_round_finished',
          at: finishedAt,
          runId: current.id,
          pr: current.pr,
          step: current.currentStep,
          round: roundNumber,
          comment: publicComment(comment, secrets),
          decision,
          action: 'human_gate',
          blockedOnHuman: true,
          link: runLink(current.id),
        });
        store.addEvent(state, {
          id: randomUUID(),
          type: 'blocked_on_human',
          at: current.blockedAt,
          runId: current.id,
          pr: current.pr,
          step: current.currentStep,
          decisionNeeded: current.decisionNeeded,
          link: runLink(current.id),
        });
        return current;
      });
      return;
    }

    try {
      const pr = store.getRun(runId).pr;
      const worktree = await github.prepareWorktree(pr);
      const implementation = await copilot.implementComment({
        workDir: worktree.dir,
        comment,
        pr: worktree.pr,
        modelSettings: settings.implement,
      });
      const push = await github.commitAndPush({
        dir: worktree.dir,
        message: `Address review comment ${comment.id}`,
        pr: worktree.pr,
      });
      if (!push.pushed) {
        throw new Error(push.reason || 'Implementation produced no changes to push');
      }
      const resolved = await github.resolveReviewThread(worktree.pr, comment);
      if (!resolved.resolved && comment.kind === 'review') {
        throw new Error(resolved.reason || 'Could not mark the review thread resolved');
      }

      await persist((state) => {
        const current = state.runs.find((item) => item.id === runId);
        if (!current) return null;
        const finishedAt = now();
        const round = current.commentLoop.rounds.at(-1);
        round.finishedAt = finishedAt;
        round.decision = decision;
        round.action = 'resolved';
        round.blockedOnHuman = false;
        round.note = redactText(implementation.summary || 'Comment addressed and thread resolved.', secrets);
        round.resolved = Boolean(resolved.resolved);
        current.processedCommentIds = [...new Set([...(current.processedCommentIds ?? []), comment.id])];
        current.pendingComments = (current.pendingComments ?? []).filter((item) => item.id !== comment.id);
        current.commentLoop.roundsCompleted = roundNumber;
        current.commentLoop.status = 'resolved';
        current.updatedAt = finishedAt;
        store.addEvent(state, {
          id: randomUUID(),
          type: 'comment_loop_round_finished',
          at: finishedAt,
          runId: current.id,
          pr: current.pr,
          step: current.currentStep,
          round: roundNumber,
          comment: publicComment(comment, secrets),
          decision,
          action: 'resolved',
          blockedOnHuman: false,
          link: runLink(current.id),
        });
        return current;
      });
    } catch (error) {
      await persist((state) => {
        const current = state.runs.find((item) => item.id === runId);
        if (!current) return null;
        const finishedAt = now();
        const round = current.commentLoop.rounds.at(-1);
        round.finishedAt = finishedAt;
        round.decision = decision;
        round.action = 'human_gate';
        round.blockedOnHuman = true;
        round.note = safeErrorMessage(error, secrets);
        current.commentLoop.roundsCompleted = roundNumber;
        Object.assign(current, blockWatchRun(current, {
          at: finishedAt,
          decisionNeeded: 'The comment looked in scope, but the factory could not finish the code change. A person needs to inspect it.',
        }));
        store.addEvent(state, {
          id: randomUUID(),
          type: 'comment_loop_round_finished',
          at: finishedAt,
          runId: current.id,
          pr: current.pr,
          step: current.currentStep,
          round: roundNumber,
          comment: publicComment(comment, secrets),
          decision,
          action: 'human_gate',
          blockedOnHuman: true,
          link: runLink(current.id),
        });
        store.addEvent(state, {
          id: randomUUID(),
          type: 'blocked_on_human',
          at: current.blockedAt,
          runId: current.id,
          pr: current.pr,
          step: current.currentStep,
          decisionNeeded: current.decisionNeeded,
          link: runLink(current.id),
        });
        return current;
      });
    }
  }

  return { runLoop };
}

function publicComment(comment, secrets) {
  return {
    id: comment.id,
    kind: comment.kind,
    author: comment.author,
    body: redactText(comment.body, secrets),
    url: comment.url,
    path: comment.path,
  };
}
