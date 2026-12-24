import { createHmac, timingSafeEqual } from 'node:crypto';

export function signWebhookBody(rawBody, secret) {
  const digest = createHmac('sha256', secret).update(rawBody).digest('hex');
  return `sha256=${digest}`;
}

export function verifyWebhookSignature({ rawBody, signatureHeader, secret }) {
  if (!secret) {
    return { ok: false, status: 503, error: 'Webhook secret is not configured' };
  }
  if (!signatureHeader || typeof signatureHeader !== 'string') {
    return { ok: false, status: 401, error: 'Missing webhook signature' };
  }
  if (!signatureHeader.startsWith('sha256=')) {
    return { ok: false, status: 401, error: 'Unsupported webhook signature' };
  }

  const expected = Buffer.from(signWebhookBody(rawBody, secret), 'utf8');
  const actual = Buffer.from(signatureHeader, 'utf8');
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { ok: false, status: 401, error: 'Invalid webhook signature' };
  }
  return { ok: true };
}

export function parseWebhookPayload(rawBody) {
  const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody ?? '');
  if (!text.trim()) {
    const error = new Error('Webhook body is empty');
    error.status = 400;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    const error = new Error('Webhook body is not valid JSON');
    error.status = 400;
    throw error;
  }
}

export function repositoryFullName(payload) {
  return payload?.repository?.full_name || payload?.repository?.name || '';
}

export function extractPullRequest(payload, eventName) {
  if (payload?.pull_request?.number) {
    return summarizePullRequest(payload.pull_request, payload.repository);
  }
  if (eventName === 'issue_comment' && payload?.issue?.pull_request && payload.issue.number) {
    return {
      repo: payload.repository?.full_name,
      number: payload.issue.number,
      title: payload.issue.title || `PR #${payload.issue.number}`,
      url: payload.issue.html_url || payload.issue.pull_request.html_url,
      headRef: null,
      headSha: null,
    };
  }
  const fromCheck = payload?.check_run?.pull_requests?.[0] || payload?.workflow_run?.pull_requests?.[0];
  if (fromCheck?.number) {
    return {
      repo: payload.repository?.full_name,
      number: fromCheck.number,
      title: `PR #${fromCheck.number}`,
      url: fromCheck.url || payload.repository?.html_url,
      headRef: fromCheck.head?.ref || payload.workflow_run?.head_branch || null,
      headSha: fromCheck.head?.sha || payload.check_run?.head_sha || payload.workflow_run?.head_sha || null,
    };
  }
  return null;
}

export function extractComment(payload, eventName) {
  if (eventName === 'pull_request_review_comment' && payload?.action === 'created' && payload.comment) {
    return {
      id: String(payload.comment.id),
      nodeId: payload.comment.node_id || null,
      kind: 'review',
      body: payload.comment.body || '',
      author: payload.comment.user?.login || payload.sender?.login || 'unknown',
      url: payload.comment.html_url || null,
      path: payload.comment.path || null,
      inReplyToId: payload.comment.in_reply_to_id ? String(payload.comment.in_reply_to_id) : null,
    };
  }
  if (
    eventName === 'issue_comment'
    && payload?.action === 'created'
    && payload?.issue?.pull_request
    && payload.comment
  ) {
    return {
      id: String(payload.comment.id),
      nodeId: payload.comment.node_id || null,
      kind: 'issue',
      body: payload.comment.body || '',
      author: payload.comment.user?.login || payload.sender?.login || 'unknown',
      url: payload.comment.html_url || null,
      path: null,
      inReplyToId: null,
    };
  }
  return null;
}

export function extractFailedCheck(payload, eventName) {
  if (eventName === 'check_run' && payload?.action === 'completed') {
    const conclusion = payload.check_run?.conclusion;
    if (conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'cancelled') {
      return {
        kind: 'check_run',
        name: payload.check_run?.name || 'check_run',
        conclusion,
        url: payload.check_run?.html_url || payload.check_run?.details_url || null,
        headSha: payload.check_run?.head_sha || null,
      };
    }
  }
  if (eventName === 'workflow_run' && payload?.action === 'completed') {
    const conclusion = payload.workflow_run?.conclusion;
    if (conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'cancelled') {
      return {
        kind: 'workflow_run',
        name: payload.workflow_run?.name || payload.workflow?.name || 'workflow_run',
        conclusion,
        url: payload.workflow_run?.html_url || null,
        headSha: payload.workflow_run?.head_sha || null,
      };
    }
  }
  return null;
}

function summarizePullRequest(pullRequest, repository) {
  return {
    repo: repository?.full_name,
    number: pullRequest.number,
    title: pullRequest.title || `PR #${pullRequest.number}`,
    url: pullRequest.html_url,
    headRef: pullRequest.head?.ref || null,
    headSha: pullRequest.head?.sha || null,
    state: pullRequest.state || null,
  };
}
