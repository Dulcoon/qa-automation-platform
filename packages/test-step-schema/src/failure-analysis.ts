import { z } from 'zod';

export const FailureAnalysisOutputV1Schema = z.object({
  schemaVersion: z.literal('1.0'),
  classification: z.enum([
    'application_error',
    'ui_regression',
    'locator_failure',
    'assertion_failure',
    'network_failure',
    'auth_authorization',
    'test_data_issue',
    'infrastructure_error',
    'flaky_timing',
    'unknown',
  ]),
  summary: z.string().min(1).max(1000),
  confirmedFacts: z.array(z.string().max(500)).min(1),
  likelyRootCause: z.string().min(1).max(1500),
  alternativeExplanations: z.array(z.string().max(500)),
  evidenceRefs: z.array(
    z.object({
      refType: z.enum(['assertion', 'step', 'screenshot', 'trace', 'console_log', 'network_log']),
      refId: z.string().min(1),
      excerpt: z.string().max(500),
    }),
  ),
  suggestedInvestigationSteps: z.array(z.string().max(500)),
  suggestedRecommendations: z.array(z.string().max(500)),
  limitations: z.array(z.string().max(500)),
  indicativeConfidence: z.enum(['low', 'medium', 'high']),
});

export type FailureAnalysisOutputV1 = z.infer<typeof FailureAnalysisOutputV1Schema>;

export function validateFailureAnalysisOutput(input: unknown) {
  return FailureAnalysisOutputV1Schema.safeParse(input);
}

