import { z } from 'zod';

export const TargetLocatorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('path'), value: z.string().min(1) }),
  z.object({ kind: z.literal('test_id'), value: z.string().min(1) }),
  z.object({
    kind: z.literal('role'),
    role: z.string().min(1),
    name: z.string().min(1),
    exact: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('label'),
    value: z.string().min(1),
    exact: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('text'),
    value: z.string().min(1),
    exact: z.boolean().optional(),
  }),
  z.object({ kind: z.literal('placeholder'), value: z.string().min(1) }),
  z.object({ kind: z.literal('css'), value: z.string().min(1) }),
  z.object({ kind: z.literal('page_url') }),
  z.object({
    kind: z.literal('api_request'),
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
    pathPattern: z.string().min(1),
  }),
]);
export type TargetLocator = z.infer<typeof TargetLocatorSchema>;

export const StepInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('literal'), value: z.string() }),
  z.object({ kind: z.literal('fixture'), key: z.string().min(1) }),
  z.object({ kind: z.literal('target_account'), field: z.enum(['username', 'password']) }),
  z.object({
    kind: z.literal('synthetic'),
    prefix: z.string().min(1),
    format: z.enum(['email', 'text', 'slug', 'number']).optional(),
  }),
]);
export type StepInput = z.infer<typeof StepInputSchema>;

export const STEP_ACTIONS = [
  'navigate',
  'click',
  'fill',
  'select_option',
  'check',
  'uncheck',
  'press',
  'hover',
  'wait_for_visible',
  'screenshot_checkpoint',
] as const;

export const SAFETY_CLASSES = [
  'read_only',
  'safe_synthetic_mutation',
  'requires_explicit_policy',
] as const;

export const TestStepSchema = z.object({
  sequence: z.number().int().min(1),
  action: z.enum(STEP_ACTIONS),
  target: TargetLocatorSchema.optional(),
  input: StepInputSchema.optional(),
  safetyClass: z.enum(SAFETY_CLASSES).default('read_only'),
  timeoutMs: z.number().int().min(500).max(60000).default(10000),
  failurePolicy: z.enum(['abort_test', 'continue_and_flag']).default('abort_test'),
  description: z.string().max(500).optional(),
});
export type TestStep = z.infer<typeof TestStepSchema>;

export const ASSERTION_TYPES = [
  'url_equals',
  'url_contains',
  'url_matches',
  'element_visible',
  'element_hidden',
  'element_enabled',
  'element_disabled',
  'text_equals',
  'text_contains',
  'input_value_equals',
  'element_count_equals',
  'element_count_gt',
  'api_response_status',
] as const;

export const TestAssertionSchema = z.object({
  sequence: z.number().int().min(1),
  type: z.enum(ASSERTION_TYPES),
  target: TargetLocatorSchema,
  expected: z.object({
    value: z.union([z.string(), z.number(), z.boolean()]).optional(),
    statusCode: z.number().int().min(100).max(599).optional(),
    pattern: z.string().optional(),
  }),
  required: z.boolean().default(true),
  description: z.string().max(500).optional(),
});
export type TestAssertion = z.infer<typeof TestAssertionSchema>;

export const TestCaseDslV1Schema = z.object({
  schemaVersion: z.literal('1.0'),
  testCaseKey: z
    .string()
    .regex(/^[A-Z0-9][A-Z0-9_-]{2,63}$/)
    .optional(),
  title: z.string().min(3).max(200),
  description: z.string().max(2000).optional(),
  category: z.enum([
    'functional',
    'validation',
    'crud',
    'authentication',
    'authorization',
    'navigation',
    'negative',
    'boundary',
    'search_filter',
    'error_state',
  ]),
  priority: z.enum(['critical', 'high', 'medium', 'low']),
  riskRationale: z.string().max(500).optional(),
  role: z.string().min(1).max(100).optional(),
  expectedSummary: z.string().max(1000).optional(),
  provenanceRefs: z
    .array(
      z.object({
        entityType: z.enum(['route', 'page', 'ui_element', 'api_endpoint', 'role_access']),
        entityId: z.string().min(1),
      }),
    )
    .optional(),
  preconditions: z.array(
    z.object({
      type: z.enum(['authenticated_state', 'role_profile', 'seed_fixture', 'starting_path']),
      value: z.string().min(1),
    }),
  ),
  steps: z.array(TestStepSchema).min(1).max(100),
  assertions: z.array(TestAssertionSchema).min(1).max(50),
});
export type TestCaseDslV1 = z.infer<typeof TestCaseDslV1Schema>;

export function validateTestCaseDsl(input: unknown) {
  return TestCaseDslV1Schema.safeParse(input);
}

export function requiresExplicitSafetyPolicy(dsl: TestCaseDslV1): boolean {
  return dsl.steps.some((step) => step.safetyClass === 'requires_explicit_policy');
}

