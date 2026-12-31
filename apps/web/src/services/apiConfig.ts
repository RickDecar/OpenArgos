/**
 * Resolves the BFF HTTP base URL from `VITE_API_URL` or the active browser hostname.
 * Setting `VITE_API_URL=/` enables same-origin reverse-proxy routing (e.g. Caddy TLS).
 */
export function resolveApiBaseUrl(override?: string): string {
  const envUrl = (override ?? import.meta.env.VITE_API_URL ?? '').trim();
  if (envUrl === '/') return '';
  if (envUrl) return envUrl.replace(/\/+$/, '');
  const host =
    typeof window !== 'undefined' && window.location.hostname
      ? window.location.hostname
      : 'localhost';
  const protocol =
    typeof window !== 'undefined' && window.location.protocol === 'https:'
      ? 'https:'
      : 'http:';
  return `${protocol}//${host}:4000`;
}

/**
 * Resolves the BFF WebSocket endpoint URL from `VITE_WS_URL` or the active browser hostname.
 * Setting a relative path such as `VITE_WS_URL=/ws` binds to the current origin host/TLS scheme.
 */
export function resolveWsBaseUrl(override?: string): string {
  const envUrl = (override ?? import.meta.env.VITE_WS_URL ?? '').trim();
  const protocol =
    typeof window !== 'undefined' && window.location.protocol === 'https:'
      ? 'wss:'
      : 'ws:';
  if (envUrl.startsWith('/')) {
    const hostWithPort =
      typeof window !== 'undefined' && window.location.host
        ? window.location.host
        : 'localhost:4000';
    return `${protocol}//${hostWithPort}${envUrl}`;
  }
  if (envUrl) return envUrl;
  const host =
    typeof window !== 'undefined' && window.location.hostname
      ? window.location.hostname
      : 'localhost';
  return `${protocol}//${host}:4000/ws`;
}
