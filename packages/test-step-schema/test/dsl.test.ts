import test from 'node:test';
import assert from 'node:assert/strict';
import {
  requiresExplicitSafetyPolicy,
  validateFailureAnalysisOutput,
  validateTestCaseDsl,
} from '../src/index';

test('accepts valid TestCaseDslV1 login test', () => {
  const result = validateTestCaseDsl({
    schemaVersion: '1.0',
    testCaseKey: 'AUTH-LOGIN-001',
    title: 'Customer can login with valid credentials',
    category: 'authentication',
    priority: 'critical',
    role: 'Customer',
    preconditions: [{ type: 'authenticated_state', value: 'logged_out' }],
    steps: [
      { sequence: 1, action: 'navigate', target: { kind: 'path', value: '/login' } },
      {
        sequence: 2,
        action: 'fill',
        target: { kind: 'label', value: 'Email' },
        input: { kind: 'target_account', field: 'username' },
      },
      {
        sequence: 3,
        action: 'click',
        target: { kind: 'role', role: 'button', name: 'Sign in' },
      },
    ],
    assertions: [
      {
        sequence: 1,
        type: 'url_contains',
        target: { kind: 'page_url' },
        expected: { value: '/dashboard' },
        required: true,
      },
    ],
  });

  assert.equal(result.success, true);
  if (result.success) {
    assert.equal(requiresExplicitSafetyPolicy(result.data), false);
  }
});

test('rejects unknown action or missing assertions', () => {
  const result = validateTestCaseDsl({
    schemaVersion: '1.0',
    title: 'Unsafe raw script',
    category: 'functional',
    priority: 'low',
    preconditions: [],
    steps: [{ sequence: 1, action: 'eval_js' }],
    assertions: [],
  });

  assert.equal(result.success, false);
});

test('validates advisory FailureAnalysisOutputV1', () => {
  const parsed = validateFailureAnalysisOutput({
    schemaVersion: '1.0',
    classification: 'locator_failure',
    summary: 'Submit button not visible within timeout.',
    confirmedFacts: ['Assertion #1 element_visible failed after 10000ms.'],
    likelyRootCause: 'Button label may have changed from Save to Save Changes.',
    alternativeExplanations: ['Page failed to hydrate due to 500 error.'],
    evidenceRefs: [
      { refType: 'assertion', refId: 'asr_1', excerpt: 'Expected visible button[name=Save]' },
    ],
    suggestedInvestigationSteps: ['Inspect DOM snapshot at step 3.'],
    suggestedRecommendations: ['Propose draft update to locator text.'],
    limitations: ['Network response body was redacted.'],
    indicativeConfidence: 'medium',
  });

  assert.equal(parsed.success, true);
});

