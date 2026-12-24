import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { loadConfig } from '../lib/config.js';
import { redactText, redactValue, safeErrorMessage } from '../lib/secrets.js';
import { signWebhookBody, verifyWebhookSignature } from '../lib/webhook.js';
import { parseJudgement } from '../lib/copilot-agent.js';

describe('secret handling and webhook signatures', () => {
  it('verifies the GitHub documented signature example', () => {
    const secret = "It's a Secret to Everybody";
    const payload = 'Hello, World!';
    const signature = signWebhookBody(payload, secret);
    assert.equal(signature, 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17');
    assert.equal(verifyWebhookSignature({ rawBody: payload, signatureHeader: signature, secret }).ok, true);
    assert.equal(verifyWebhookSignature({ rawBody: payload, signatureHeader: 'sha256=00', secret }).ok, false);
  });

  it('redacts configured secrets and token-shaped strings', () => {
    const token = 'github_pat_abcdefghijklmnopqrstuvwxyz';
    const redacted = redactValue({
      authorization: `Bearer ${token}`,
      comment: `please use ${token}`,
      nested: { secret: 'should-hide' },
    }, [token]);
    assert.equal(redacted.authorization, '[redacted]');
    assert.equal(redacted.comment.includes(token), false);
    assert.equal(redacted.nested.secret, '[redacted]');
    assert.equal(redactValue({ githubTokenConfigured: true }, [token]).githubTokenConfigured, true);
    assert.equal(redactText(`token ${token}`, [token]).includes(token), false);
    assert.equal(safeErrorMessage(new Error(`failed with ${token}`), [token]).includes(token), false);
  });

  it('refuses Auto as a Copilot model', () => {
    assert.throws(() => loadConfig({ COPILOT_MODEL: 'auto' }), /Auto is not allowed/);
    const config = loadConfig({});
    assert.equal(config.copilotModel, 'gpt-6.2-sol');
    assert.equal(config.copilotReasoningEffort, 'max');
  });

  it('treats an unreadable agent judgement as ambiguous', () => {
    const decision = parseJudgement('not json');
    assert.equal(decision.ambiguous, true);
    assert.equal(decision.inScope, false);
  });

  it('matches Node HMAC output for a signed payload', () => {
    const body = '{"ok":true}';
    const secret = 'abc';
    const expected = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    assert.equal(signWebhookBody(body, secret), expected);
  });
});
