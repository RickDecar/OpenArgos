import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';

/** Error thrown when a URL violates OpenArgos SSRF or protocol guardrails. */
export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

/** Error thrown when an upstream streamed body exceeds the configured byte cap. */
export class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Upstream payload exceeded limit of ${maxBytes} bytes`);
    this.name = 'PayloadTooLargeError';
  }
}

/** Error thrown when an upstream HTTP/HTTPS request exceeds its timeout budget. */
export class UpstreamTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Upstream request timed out after ${timeoutMs}ms`);
    this.name = 'UpstreamTimeoutError';
  }
}

/** Validated public URL together with its DNS-resolved public IP pinned for connection. */
export interface PinnedSafeUrl {
  url: URL;
  pinnedAddress: string;
  family: 4 | 6;
}

/** Optional validation controls for `assertSafePublicUrl`. */
export interface SafeUrlOptions {
  allowHttp?: boolean;
  allowedHostnames?: ReadonlySet<string>;
  lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

/** Options for `fetchPinnedHttpsMedia`. */
export interface PinnedMediaFetchOptions extends SafeUrlOptions {
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
}

/** Result returned by `fetchPinnedHttpsMedia`. */
export interface PinnedMediaResponse {
  status: number;
  contentType: string;
  lastModified: string | null;
  body: Buffer;
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (
    (((parts[0] ?? 0) << 24) >>> 0) +
    (((parts[1] ?? 0) << 16) >>> 0) +
    (((parts[2] ?? 0) << 8) >>> 0) +
    ((parts[3] ?? 0) >>> 0)
  );
}

function isPrivateIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  const ranges: Array<[number, number]> = [
    [ipv4ToInt('0.0.0.0'), ipv4ToInt('0.255.255.255')], // Current network
    [ipv4ToInt('10.0.0.0'), ipv4ToInt('10.255.255.255')], // RFC1918
    [ipv4ToInt('100.64.0.0'), ipv4ToInt('100.127.255.255')], // CGNAT
    [ipv4ToInt('127.0.0.0'), ipv4ToInt('127.255.255.255')], // Loopback
    [ipv4ToInt('169.254.0.0'), ipv4ToInt('169.254.255.255')], // Link-local / Cloud IMDS
    [ipv4ToInt('172.16.0.0'), ipv4ToInt('172.31.255.255')], // RFC1918
    [ipv4ToInt('192.0.0.0'), ipv4ToInt('192.0.0.255')], // IETF protocol
    [ipv4ToInt('192.0.2.0'), ipv4ToInt('192.0.2.255')], // TEST-NET-1
    [ipv4ToInt('192.168.0.0'), ipv4ToInt('192.168.255.255')], // RFC1918
    [ipv4ToInt('198.18.0.0'), ipv4ToInt('198.19.255.255')], // Benchmark
    [ipv4ToInt('224.0.0.0'), ipv4ToInt('255.255.255.255')], // Multicast + Reserved
  ];
  return ranges.some(([start, end]) => n >= start && n <= end);
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to a private, loopback, link-local,
 * unique-local, multicast, or reserved range.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  const version = net.isIP(cleaned);
  if (version === 4) {
    return isPrivateIpv4(cleaned);
  }
  if (version === 6) {
    if (cleaned === '::' || cleaned === '::1') return true;
    // IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (cleaned.startsWith('::ffff:')) {
      const mapped = cleaned.slice('::ffff:'.length);
      if (net.isIPv4(mapped)) {
        return isPrivateIpv4(mapped);
      }
      const hexParts = mapped.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0] ?? '', 16);
        const lo = parseInt(hexParts[1] ?? '', 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
          return isPrivateIpv4(ipv4);
        }
      }
      return true;
    }
    const hextets = cleaned.split(':');
    const firstHextet = parseInt(hextets[0] ?? '0', 16);
    const secondHextet = parseInt(hextets[1] ?? '0', 16);
    if (Number.isNaN(firstHextet)) return true;
    // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48) can embed private IPv4
    if (firstHextet === 0x0064 && secondHextet === 0xff9b) return true;
    // Discard-only (100::/64), documentation (2001:db8::/32), 6to4 (2002::/16)
    if (firstHextet === 0x0100 && cleaned.startsWith('100::')) return true;
    if (firstHextet === 0x2001 && secondHextet === 0x0db8) return true;
    if (firstHextet === 0x2002) return true;
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8
    return false;
  }
  return true;
}

const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

/**
 * Validates that a URL is safe for server-side fetching and returns its pinned public IP:
 * - Enforces HTTPS (or HTTP only when `allowHttp` is true)
 * - Rejects credentials in URLs
 * - Enforces optional hostname allowlist
 * - Blocks localhost/private/loopback/link-local IP literals and DNS-resolved private IPs
 */
export async function assertSafePublicUrl(
  rawUrl: string,
  options: SafeUrlOptions = {},
): Promise<PinnedSafeUrl> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new UnsafeUrlError('Invalid URL syntax');
  }

  const allowedProtocols = options.allowHttp ? ['https:', 'http:'] : ['https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new UnsafeUrlError(`Disallowed URL protocol: ${parsed.protocol}`);
  }

  if (parsed.username || parsed.password) {
    throw new UnsafeUrlError('Embedded URL credentials are forbidden');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || hostname === 'localhost') {
    throw new UnsafeUrlError(`Blocked host: ${hostname || 'empty'}`);
  }

  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    throw new UnsafeUrlError(`Blocked local hostname suffix: ${hostname}`);
  }

  if (options.allowedHostnames && !options.allowedHostnames.has(hostname)) {
    throw new UnsafeUrlError(`Hostname not in allowlist: ${hostname}`);
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new UnsafeUrlError(`Blocked private/reserved IP address: ${hostname}`);
    }
    return { url: parsed, pinnedAddress: hostname, family: ipVersion as 4 | 6 };
  }

  const lookup =
    options.lookupFn ??
    ((host: string) => dns.lookup(host, { all: true, verbatim: true }));

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookup(hostname);
  } catch {
    throw new UnsafeUrlError(`DNS lookup failed for host: ${hostname}`);
  }

  if (records.length === 0) {
    throw new UnsafeUrlError(`DNS returned no addresses for host: ${hostname}`);
  }

  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new UnsafeUrlError(
        `Hostname ${hostname} resolved to private/reserved IP ${record.address}`,
      );
    }
  }

  const primary = records[0]!;
  return {
    url: parsed,
    pinnedAddress: primary.address,
    family: primary.family === 6 ? 6 : 4,
  };
}

/**
 * Reads a Web `Response` stream incrementally, aborting immediately if bytes exceed `maxBytes`
 * so oversized payloads are never buffered completely in memory.
 */
export async function readLimitedResponseBody(
  res: Response,
  maxBytes: number,
): Promise<Buffer> {
  const declaredLen = Number(res.headers.get('content-length'));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await res.body?.cancel();
    throw new PayloadTooLargeError(maxBytes);
  }

  if (!res.body) {
    return Buffer.alloc(0);
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new PayloadTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total);
}

/**
 * Performs an HTTPS GET pinned directly to the DNS-validated public IP (preventing DNS rebinding),
 * revalidating every redirect hop (up to `maxRedirects`), enforcing `timeoutMs`, and streaming
 * chunks with an immediate cutoff at `maxBytes`.
 */
export async function fetchPinnedHttpsMedia(
  rawUrl: string,
  options: PinnedMediaFetchOptions = {},
): Promise<PinnedMediaResponse> {
  const maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxRedirects = options.maxRedirects ?? 3;

  let currentUrl = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const pinned = await assertSafePublicUrl(currentUrl, {
      allowHttp: false,
      allowedHostnames: options.allowedHostnames,
      lookupFn: options.lookupFn,
    });

    const hopResult = await new Promise<
      | { kind: 'redirect'; location: string }
      | { kind: 'response'; data: PinnedMediaResponse }
    >((resolve, reject) => {
      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const req = https.request(
        {
          protocol: pinned.url.protocol,
          hostname: pinned.url.hostname,
          port: pinned.url.port ? Number(pinned.url.port) : 443,
          path: `${pinned.url.pathname}${pinned.url.search}`,
          method: 'GET',
          servername: pinned.url.hostname,
          headers: {
            Host: pinned.url.host,
            Accept: 'image/*',
            'User-Agent': 'OpenArgos/0.2',
            ...options.headers,
          },
          lookup: (_hostname, lookupOpts, cb) => {
            if (typeof lookupOpts === 'object' && lookupOpts?.all) {
              (
                cb as (
                  err: NodeJS.ErrnoException | null,
                  addresses: Array<{ address: string; family: number }>,
                ) => void
              )(null, [{ address: pinned.pinnedAddress, family: pinned.family }]);
            } else {
              cb(null, pinned.pinnedAddress, pinned.family);
            }
          },
        },
        (res) => {
          const status = res.statusCode ?? 502;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            settled = true;
            resolve({
              kind: 'redirect',
              location: new URL(res.headers.location, pinned.url).toString(),
            });
            return;
          }

          const contentType = (res.headers['content-type'] ?? '')
            .split(';')[0]
            ?.trim()
            .toLowerCase();
          const lastModified =
            typeof res.headers['last-modified'] === 'string'
              ? res.headers['last-modified']
              : null;

          const declaredLen = Number(res.headers['content-length']);
          if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
            req.destroy();
            fail(new PayloadTooLargeError(maxBytes));
            return;
          }

          const chunks: Buffer[] = [];
          let total = 0;

          res.on('data', (chunk: Buffer) => {
            total += chunk.byteLength;
            if (total > maxBytes) {
              req.destroy();
              fail(new PayloadTooLargeError(maxBytes));
              return;
            }
            chunks.push(chunk);
          });

          res.on('end', () => {
            if (settled) return;
            settled = true;
            resolve({
              kind: 'response',
              data: {
                status,
                contentType: contentType ?? '',
                lastModified,
                body: Buffer.concat(chunks, total),
              },
            });
          });

          res.on('error', (err) => fail(err));
        },
      );

      req.setTimeout(timeoutMs, () => {
        req.destroy();
        fail(new UpstreamTimeoutError(timeoutMs));
      });

      req.on('error', (err) => fail(err));
      req.end();
    });

    if (hopResult.kind === 'response') {
      return hopResult.data;
    }

    if (hop === maxRedirects) {
      throw new UnsafeUrlError(`Exceeded maximum redirects (${maxRedirects})`);
    }
    currentUrl = hopResult.location;
  }

  throw new UnsafeUrlError('Redirect resolution exhausted');
}
