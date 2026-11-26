import type { BrowserContext } from 'playwright';
import {
  isHostAllowed,
  resolveAndValidateHostname,
  validateTargetUrlSyntax,
} from '@qa-platform/browser-core';

export interface BlockedNavigationRecord {
  url: string;
  reason: string;
  occurredAt: string;
}

export async function attachEgressAllowlistGuard(
  context: BrowserContext,
  allowedHosts: readonly string[],
  onBlocked: (record: BlockedNavigationRecord) => void,
): Promise<void> {
  await context.route('**/*', async (route) => {
    const requestUrl = route.request().url();
    if (requestUrl.startsWith('data:') || requestUrl.startsWith('blob:') || requestUrl === 'about:blank') {
      await route.continue();
      return;
    }

    const syntax = validateTargetUrlSyntax(requestUrl);
    if (!syntax.valid || !syntax.hostname) {
      onBlocked({
        url: requestUrl,
        reason: syntax.reason ?? 'Invalid target URL',
        occurredAt: new Date().toISOString(),
      });
      await route.abort('blockedbyclient');
      return;
    }

    if (!isHostAllowed(syntax.hostname, allowedHosts)) {
      onBlocked({
        url: requestUrl,
        reason: `Host ${syntax.hostname} is outside project allowlist.`,
        occurredAt: new Date().toISOString(),
      });
      await route.abort('blockedbyclient');
      return;
    }

    try {
      const dnsCheck = await resolveAndValidateHostname(syntax.hostname);
      if (!dnsCheck.allowed) {
        onBlocked({
          url: requestUrl,
          reason: dnsCheck.reason ?? 'DNS resolved to restricted IP.',
          occurredAt: new Date().toISOString(),
        });
        await route.abort('blockedbyclient');
        return;
      }
    } catch {
      onBlocked({
        url: requestUrl,
        reason: `DNS lookup failed for ${syntax.hostname}.`,
        occurredAt: new Date().toISOString(),
      });
      await route.abort('failed');
      return;
    }

    await route.continue();
  });
}

