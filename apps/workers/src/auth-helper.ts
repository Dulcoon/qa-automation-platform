import type { Locator, Page } from 'playwright';
import { redactSecretsFromText } from '@qa-platform/browser-core';

export interface RoleLoginAccount {
  username: string;
  password: string;
  loginStrategy: Record<string, unknown>;
}

export interface RoleLoginResult {
  ok: boolean;
  outcome: 'verified' | 'invalid_credentials' | 'mfa_or_captcha_blocked';
  reason?: string;
}

async function resolveSmartLocator(
  page: Page,
  spec: { kind?: string; value?: string; role?: string; name?: string } | undefined,
  fallbackCss: string,
): Promise<Locator> {
  let candidate: Locator | null = null;
  if (spec?.kind === 'test_id' && spec.value) {
    candidate = page.getByTestId(spec.value).first();
  } else if (spec?.kind === 'placeholder' && spec.value) {
    candidate = page.getByPlaceholder(spec.value).first();
  } else if (spec?.kind === 'label' && spec.value) {
    candidate = page.getByLabel(spec.value).first();
  } else if (spec?.kind === 'role' && (spec.name || spec.value)) {
    candidate = page
      .getByRole((spec.role || 'button') as Parameters<Page['getByRole']>[0], {
        name: spec.name || spec.value,
      })
      .first();
  } else if (spec?.kind === 'text' && spec.value) {
    candidate = page.getByText(spec.value).first();
  } else if (spec?.kind === 'css' && spec.value) {
    candidate = page.locator(spec.value).first();
  }

  if (candidate && (await candidate.count().catch(() => 0)) > 0) {
    return candidate;
  }
  return page.locator(fallbackCss).first();
}

export async function performRoleLogin(
  page: Page,
  baseUrl: string,
  account: RoleLoginAccount,
): Promise<RoleLoginResult> {
  const strategy = account.loginStrategy as {
    loginPath?: string;
    usernameLocator?: { kind?: string; value?: string };
    passwordLocator?: { kind?: string; value?: string };
    submitLocator?: { kind?: string; role?: string; name?: string; value?: string };
  };

  const loginPath =
    typeof strategy.loginPath === 'string' && strategy.loginPath.trim()
      ? strategy.loginPath.trim()
      : '/login';

  try {
    const loginUrl = new URL(loginPath, baseUrl).toString();
    await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });

    // Honest anti-bot / MFA gate check: NEVER bypass or solve CAPTCHA/MFA
    const antiBotGate = page.locator(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .cf-turnstile, input[autocomplete="one-time-code"]',
    );
    if (
      (await antiBotGate.count()) > 0 &&
      (await antiBotGate.first().isVisible().catch(() => false))
    ) {
      return {
        ok: false,
        outcome: 'mfa_or_captcha_blocked',
        reason:
          'Halaman login memiliki tantangan CAPTCHA atau MFA/OTP yang tidak boleh dilewati otomatis.',
      };
    }

    const userLoc = await resolveSmartLocator(
      page,
      strategy.usernameLocator,
      'input[name="username"], input[name="email"], input[type="email"], input[autocomplete="username"], input[type="text"]',
    );
    const passLoc = await resolveSmartLocator(
      page,
      strategy.passwordLocator,
      'input[type="password"]',
    );
    const submitLoc = await resolveSmartLocator(
      page,
      strategy.submitLocator,
      'button[type="submit"], input[type="submit"], form button',
    );

    await userLoc.fill(account.username, { timeout: 8000 });
    await passLoc.fill(account.password, { timeout: 8000 });
    await submitLoc.click({ timeout: 8000 });

    await page.waitForLoadState('networkidle', { timeout: 3500 }).catch(() => undefined);
    await page.waitForTimeout(300);

    const postUrl = new URL(page.url());
    const passwordStillVisible = await page
      .locator('input[type="password"]')
      .first()
      .isVisible()
      .catch(() => false);

    if (!passwordStillVisible || postUrl.pathname !== new URL(loginUrl).pathname) {
      return { ok: true, outcome: 'verified' };
    }

    return {
      ok: false,
      outcome: 'invalid_credentials',
      reason: 'Form password masih aktif pada halaman login setelah submit kredensial.',
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'Login gagal dieksekusi';
    return {
      ok: false,
      outcome: 'invalid_credentials',
      reason: redactSecretsFromText(raw, [account.password]),
    };
  }
}
