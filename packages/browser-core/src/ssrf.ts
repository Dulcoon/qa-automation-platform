import dns from 'node:dns/promises';
import net from 'node:net';

export interface UrlValidationResult {
  valid: boolean;
  normalizedUrl?: string;
  hostname?: string;
  reason?: string;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata.goog',
]);

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return -1;
  }
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

function isIpv4InCidr(ip: string, cidrBase: string, prefixLen: number): boolean {
  const ipInt = ipv4ToInt(ip);
  const baseInt = ipv4ToInt(cidrBase);
  if (ipInt < 0 || baseInt < 0) return true;
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

export function isRestrictedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] ?? '';
  const ipVersion = net.isIP(ip);

  if (ipVersion === 4) {
    const blockedCidrs: Array<[string, number]> = [
      ['0.0.0.0', 8],
      ['10.0.0.0', 8],
      ['100.64.0.0', 10],
      ['127.0.0.0', 8],
      ['169.254.0.0', 16],
      ['172.16.0.0', 12],
      ['192.0.0.0', 24],
      ['192.168.0.0', 16],
      ['198.18.0.0', 15],
      ['224.0.0.0', 4],
      ['240.0.0.0', 4],
    ];
    return blockedCidrs.some(([base, prefix]) => isIpv4InCidr(ip, base, prefix));
  }

  if (ipVersion === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab]/.test(ip)) return true; // link-local fe80::/10
    if (ip.startsWith('ff')) return true; // multicast

    const mappedMatch = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
    if (mappedMatch?.[1]) {
      return isRestrictedIpAddress(mappedMatch[1]);
    }
    // Check hex IPv4-mapped form like ::ffff:7f00:1
    const hexMapped = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMapped?.[1] && hexMapped?.[2]) {
      const hi = parseInt(hexMapped[1], 16);
      const lo = parseInt(hexMapped[2], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isRestrictedIpAddress(ipv4);
    }
    return false;
  }

  return true;
}

function isPrivateDevOverrideEnabled(): boolean {
  return (
    process.env.ALLOW_PRIVATE_TARGETS_IN_DEV === 'true' &&
    process.env.NODE_ENV !== 'production'
  );
}

export function validateTargetUrlSyntax(
  rawUrl: string,
  options: { requireHttps?: boolean; allowPrivateForDev?: boolean } = {},
): UrlValidationResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { valid: false, reason: 'Malformed URL.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Embedded credentials in URL are prohibited.' };
  }

  const allowedProtocols = options.requireHttps ? ['https:'] : ['https:', 'http:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    return { valid: false, reason: `Unsupported protocol: ${parsed.protocol}` };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const allowPrivate = options.allowPrivateForDev ?? isPrivateDevOverrideEnabled();

  if (!hostname) {
    return { valid: false, reason: 'Blocked hostname: empty' };
  }

  if (!allowPrivate) {
    if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
      return { valid: false, reason: `Blocked hostname: ${hostname}` };
    }

    if (net.isIP(hostname) !== 0 && isRestrictedIpAddress(hostname)) {
      return { valid: false, reason: `Restricted IP address: ${hostname}` };
    }
  } else if (hostname === '169.254.169.254' || hostname === 'metadata.google.internal') {
    return { valid: false, reason: 'Cloud metadata endpoints are always blocked.' };
  }

  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    hostname,
  };
}

export function isHostAllowed(hostname: string, allowedHosts: readonly string[]): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!normalized) return false;
  if (!isPrivateDevOverrideEnabled() && BLOCKED_HOSTNAMES.has(normalized)) return false;

  return allowedHosts.some((entry) => {
    const cleanEntry = entry.trim().toLowerCase();
    if (!cleanEntry) return false;
    if (cleanEntry.startsWith('*.')) {
      const suffix = cleanEntry.slice(1); // ".example.test"
      return normalized.endsWith(suffix) && normalized.length > suffix.length;
    }
    return normalized === cleanEntry;
  });
}

export async function resolveAndValidateHostname(hostname: string): Promise<{
  allowed: boolean;
  resolvedIps: string[];
  reason?: string;
}> {
  const cleanHost = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const allowPrivate = isPrivateDevOverrideEnabled();

  if (net.isIP(cleanHost) !== 0) {
    if (cleanHost === '169.254.169.254') {
      return { allowed: false, resolvedIps: [cleanHost], reason: 'Cloud metadata IP is blocked.' };
    }
    if (!allowPrivate && isRestrictedIpAddress(cleanHost)) {
      return { allowed: false, resolvedIps: [cleanHost], reason: `Restricted IP: ${cleanHost}` };
    }
    return { allowed: true, resolvedIps: [cleanHost] };
  }

  const records = await dns.lookup(cleanHost, { all: true, verbatim: true });
  if (records.length === 0) {
    return { allowed: false, resolvedIps: [], reason: 'Hostname resolved to zero addresses.' };
  }

  const resolvedIps = records.map((r) => r.address);
  if (resolvedIps.includes('169.254.169.254')) {
    return { allowed: false, resolvedIps, reason: 'Cloud metadata IP is blocked.' };
  }

  if (!allowPrivate) {
    const blocked = resolvedIps.find((ip) => isRestrictedIpAddress(ip));
    if (blocked) {
      return {
        allowed: false,
        resolvedIps,
        reason: `Hostname ${cleanHost} resolved to restricted IP ${blocked}.`,
      };
    }
  }

  return { allowed: true, resolvedIps };
}

