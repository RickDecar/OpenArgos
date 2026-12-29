import { describe, expect, it } from 'vitest';
import {
  assertSafePublicUrl,
  isPrivateOrReservedIp,
  PayloadTooLargeError,
  readLimitedResponseBody,
  UnsafeUrlError,
} from '../security/ssrf.js';

describe('SSRF protection, IP pinning, and streaming byte-cap guard (H10)', () => {
  it('identifies private, loopback, link-local, and IPv4-mapped IPv6 addresses', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.5.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.1')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    // NAT64 well-known & local-use prefixes (m3)
    expect(isPrivateOrReservedIp('64:ff9b::7f00:1')).toBe(true);
    expect(isPrivateOrReservedIp('64:ff9b:1::10.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('2002:7f00:0001::')).toBe(true);
    expect(isPrivateOrReservedIp('2001:db8::1')).toBe(true);

    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
    expect(isPrivateOrReservedIp('1.1.1.1')).toBe(false);
    expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);
  });

  it('blocks non-HTTPS, credentials, localhost, private IPs, and DNS rebinding to private IPs', async () => {
    await expect(assertSafePublicUrl('file:///etc/passwd')).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(assertSafePublicUrl('http://example.com/a.jpg')).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(
      assertSafePublicUrl('https://user:pass@example.com/a.jpg'),
    ).rejects.toThrow(UnsafeUrlError);
    await expect(assertSafePublicUrl('https://localhost/a.jpg')).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(assertSafePublicUrl('https://metadata.internal/a.jpg')).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(assertSafePublicUrl('https://169.254.169.254/latest')).rejects.toThrow(
      UnsafeUrlError,
    );
    await expect(assertSafePublicUrl('https://[::1]/secret')).rejects.toThrow(
      UnsafeUrlError,
    );

    await expect(
      assertSafePublicUrl('https://rebind.example.org/cam.jpg', {
        lookupFn: async () => [{ address: '10.0.0.5', family: 4 }],
      }),
    ).rejects.toThrow(UnsafeUrlError);
  });

  it('returns pinned public IP metadata for validated HTTPS URLs', async () => {
    const pinned = await assertSafePublicUrl(
      'https://volcanoes.usgs.gov/cams/KWcam/images/M.jpg',
      {
        lookupFn: async () => [{ address: '137.227.241.73', family: 4 }],
      },
    );
    expect(pinned.url.hostname).toBe('volcanoes.usgs.gov');
    expect(pinned.pinnedAddress).toBe('137.227.241.73');
    expect(pinned.family).toBe(4);
  });

  it('aborts streaming response mid-flight when chunks exceed maxBytes without buffering all chunks', async () => {
    let chunksPulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        controller.enqueue(new Uint8Array(64));
      },
    });
    const res = new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'image/jpeg' },
    });

    await expect(readLimitedResponseBody(res, 150)).rejects.toThrow(PayloadTooLargeError);
    // Stream aborted right after crossing 150 bytes (3 chunks of 64 = 192 bytes)
    expect(chunksPulled).toBeLessThanOrEqual(4);
  });
});
