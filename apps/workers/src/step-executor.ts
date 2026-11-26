import type { Locator, Page } from 'playwright';
import type { StepInput, TargetLocator, TestAssertion, TestStep } from '@qa-platform/test-step-schema';
import { redactSecretsFromText } from '@qa-platform/browser-core';

export interface ObservedNetworkEntry {
  method: string;
  url: string;
  pathname: string;
  status: number;
}

export interface RuntimeExecutionContext {
  baseUrl: string;
  targetAccount?: { username: string; password: string } | null;
  fixtures: Record<string, string>;
  runId: string;
  observedNetwork?: ObservedNetworkEntry[];
}

function resolveBaseLocator(page: Page, target: TargetLocator): Locator {
  switch (target.kind) {
    case 'test_id':
      return page.getByTestId(target.value);
    case 'role':
      return page.getByRole(target.role as Parameters<Page['getByRole']>[0], {
        name: target.name,
        exact: target.exact,
      });
    case 'label':
      return page.getByLabel(target.value, { exact: target.exact });
    case 'text':
      return page.getByText(target.value, { exact: target.exact });
    case 'placeholder':
      return page.getByPlaceholder(target.value);
    case 'css':
      return page.locator(target.value);
    case 'path':
    case 'page_url':
    case 'api_request':
      throw new Error(`Target kind "${target.kind}" is not a DOM element locator.`);
  }
}

function resolveSingleLocator(page: Page, target: TargetLocator): Locator {
  return resolveBaseLocator(page, target).first();
}

function resolveInput(
  input: StepInput,
  ctx: RuntimeExecutionContext,
): { value: string; isSecret: boolean } {
  switch (input.kind) {
    case 'literal':
      return { value: input.value, isSecret: false };
    case 'fixture': {
      const resolved = ctx.fixtures[input.key];
      if (resolved === undefined) {
        throw new Error(`Missing test fixture key: ${input.key}`);
      }
      return { value: resolved, isSecret: false };
    }
    case 'target_account': {
      if (!ctx.targetAccount) {
        throw new Error('Step requires target_account credentials, but none were provided.');
      }
      return {
        value:
          input.field === 'password' ? ctx.targetAccount.password : ctx.targetAccount.username,
        isSecret: input.field === 'password',
      };
    }
    case 'synthetic': {
      const suffix = `${ctx.runId.slice(0, 8)}-${Date.now()}`;
      if (input.format === 'email') {
        return { value: `${input.prefix}-${suffix}@staging-qa.example.test`, isSecret: false };
      }
      if (input.format === 'number') {
        return { value: String(Date.now() % 100000), isSecret: false };
      }
      return { value: `${input.prefix}-${suffix}`, isSecret: false };
    }
  }
}

export async function executeDslStep(
  page: Page,
  step: TestStep,
  ctx: RuntimeExecutionContext,
): Promise<{ status: 'passed' | 'failed'; safeError?: string }> {
  const knownSecrets = ctx.targetAccount?.password ? [ctx.targetAccount.password] : [];
  try {
    switch (step.action) {
      case 'navigate': {
        if (!step.target || step.target.kind !== 'path') {
          throw new Error('navigate requires target.kind = "path"');
        }
        const url = new URL(step.target.value, ctx.baseUrl).toString();
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: step.timeoutMs });
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => undefined);
        return { status: 'passed' };
      }
      case 'click': {
        if (!step.target) throw new Error('click requires target');
        await resolveSingleLocator(page, step.target).click({ timeout: step.timeoutMs });
        await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => undefined);
        return { status: 'passed' };
      }
      case 'fill': {
        if (!step.target || !step.input) throw new Error('fill requires target and input');
        const resolved = resolveInput(step.input, ctx);
        await resolveSingleLocator(page, step.target).fill(resolved.value, {
          timeout: step.timeoutMs,
        });
        return { status: 'passed' };
      }
      case 'select_option': {
        if (!step.target || !step.input) throw new Error('select_option requires target and input');
        const resolved = resolveInput(step.input, ctx);
        await resolveSingleLocator(page, step.target).selectOption(resolved.value, {
          timeout: step.timeoutMs,
        });
        return { status: 'passed' };
      }
      case 'check': {
        if (!step.target) throw new Error('check requires target');
        await resolveSingleLocator(page, step.target).check({ timeout: step.timeoutMs });
        return { status: 'passed' };
      }
      case 'uncheck': {
        if (!step.target) throw new Error('uncheck requires target');
        await resolveSingleLocator(page, step.target).uncheck({ timeout: step.timeoutMs });
        return { status: 'passed' };
      }
      case 'press': {
        if (!step.target || !step.input) throw new Error('press requires target and input');
        const resolved = resolveInput(step.input, ctx);
        await resolveSingleLocator(page, step.target).press(resolved.value, {
          timeout: step.timeoutMs,
        });
        return { status: 'passed' };
      }
      case 'hover': {
        if (!step.target) throw new Error('hover requires target');
        await resolveSingleLocator(page, step.target).hover({ timeout: step.timeoutMs });
        return { status: 'passed' };
      }
      case 'wait_for_visible': {
        if (!step.target) throw new Error('wait_for_visible requires target');
        await resolveSingleLocator(page, step.target).waitFor({
          state: 'visible',
          timeout: step.timeoutMs,
        });
        return { status: 'passed' };
      }
      case 'screenshot_checkpoint': {
        return { status: 'passed' };
      }
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Step execution error';
    return {
      status: 'failed',
      safeError: redactSecretsFromText(rawMsg, knownSecrets),
    };
  }
}

export async function evaluateDslAssertion(
  page: Page,
  assertion: TestAssertion,
  observedNetwork: ObservedNetworkEntry[] = [],
): Promise<{ status: 'passed' | 'failed'; actual: Record<string, unknown> }> {
  const currentUrl = page.url();
  try {
    switch (assertion.type) {
      case 'url_equals': {
        const expected = String(assertion.expected.value ?? '');
        return { status: currentUrl === expected ? 'passed' : 'failed', actual: { url: currentUrl } };
      }
      case 'url_contains': {
        const expected = String(assertion.expected.value ?? '');
        return {
          status: currentUrl.includes(expected) ? 'passed' : 'failed',
          actual: { url: currentUrl },
        };
      }
      case 'url_matches': {
        const pattern = new RegExp(
          assertion.expected.pattern ?? String(assertion.expected.value ?? ''),
        );
        return {
          status: pattern.test(currentUrl) ? 'passed' : 'failed',
          actual: { url: currentUrl },
        };
      }
      case 'element_visible': {
        const visible = await resolveSingleLocator(page, assertion.target).isVisible();
        return { status: visible ? 'passed' : 'failed', actual: { visible } };
      }
      case 'element_hidden': {
        const visible = await resolveSingleLocator(page, assertion.target).isVisible();
        return { status: !visible ? 'passed' : 'failed', actual: { visible } };
      }
      case 'element_enabled': {
        const enabled = await resolveSingleLocator(page, assertion.target).isEnabled();
        return { status: enabled ? 'passed' : 'failed', actual: { enabled } };
      }
      case 'element_disabled': {
        const disabled = await resolveSingleLocator(page, assertion.target).isDisabled();
        return { status: disabled ? 'passed' : 'failed', actual: { disabled } };
      }
      case 'text_equals': {
        const text =
          (await resolveSingleLocator(page, assertion.target).textContent({ timeout: 4000 }))?.trim() ??
          '';
        return {
          status: text === String(assertion.expected.value ?? '') ? 'passed' : 'failed',
          actual: { text: text.slice(0, 300) },
        };
      }
      case 'text_contains': {
        const texts = await resolveBaseLocator(page, assertion.target).allTextContents();
        const combined = texts.join(' ').replace(/\s+/g, ' ').trim();
        const expected = String(assertion.expected.value ?? '');
        return {
          status: combined.includes(expected) ? 'passed' : 'failed',
          actual: { textExcerpt: combined.slice(0, 300) },
        };
      }
      case 'input_value_equals': {
        const val = await resolveSingleLocator(page, assertion.target).inputValue({ timeout: 4000 });
        return {
          status: val === String(assertion.expected.value ?? '') ? 'passed' : 'failed',
          actual: { value: val },
        };
      }
      case 'element_count_equals': {
        const count = await resolveBaseLocator(page, assertion.target).count();
        return {
          status: count === Number(assertion.expected.value ?? 0) ? 'passed' : 'failed',
          actual: { count },
        };
      }
      case 'element_count_gt': {
        const count = await resolveBaseLocator(page, assertion.target).count();
        return {
          status: count > Number(assertion.expected.value ?? 0) ? 'passed' : 'failed',
          actual: { count },
        };
      }
      case 'api_response_status': {
        if (assertion.target.kind !== 'api_request') {
          return { status: 'failed', actual: { error: 'Target must be api_request' } };
        }
        const expectedMethod = assertion.target.method.toUpperCase();
        const pattern = assertion.target.pathPattern;
        const expectedCode = Number(assertion.expected.statusCode ?? assertion.expected.value ?? 200);
        const matches = observedNetwork.filter(
          (entry) =>
            entry.method === expectedMethod &&
            (entry.pathname === pattern || entry.pathname.includes(pattern)),
        );
        const passed = matches.some((m) => m.status === expectedCode);
        return {
          status: passed ? 'passed' : 'failed',
          actual: {
            matchedCalls: matches.length,
            observedStatuses: matches.map((m) => m.status),
          },
        };
      }
    }
  } catch (err) {
    return {
      status: 'failed',
      actual: {
        error: err instanceof Error ? err.message.slice(0, 240) : 'Assertion evaluation failed',
      },
    };
  }
}
