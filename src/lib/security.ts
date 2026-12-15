// Self-developed security helpers (renderer mirror of main-process rules).
export const ALLOWED_DOWNLOAD_HOSTS = ['huggingface.co', 'hf.co', 'modelscope.cn', 'github.com', 'objects.githubusercontent.com', 'githubusercontent.com', 'hf-mirror.com', 'api.github.com'];
export function hostAllowed(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return ALLOWED_DOWNLOAD_HOSTS.some(a => h === a || h.endsWith('.' + a));
}
export function isHttpsAllowedUrl(raw: string): boolean {
  try { const u = new URL(raw); return u.protocol === 'https:' && hostAllowed(u.hostname); }
  catch { return false; }
}
// Reject path traversal / absolute escapes inside imported project & recipe data.
export function hasTraversal(p: string): boolean {
  if (!p) return false;
  const norm = p.replace(/\\/g, '/');
  return norm.split('/').includes('..') || norm.includes('\0');
}
export function isSafeRelativeName(name: string): boolean {
  return !!name && !/[\\/]/.test(name) && name !== '.' && name !== '..' && !name.includes('\0');
}
// Redact secrets from logs before display/storage.
export function redact(text: string): string {
  return text
    .replace(/(sk-[A-Za-z0-9_-]{8,})/g, 'sk-***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***')
    .replace(/((?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s,;]+/gi, '$1***')
    .replace(/([?&](?:token|key|signature)=)[^&\s]+/gi, '$1***');
}
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// Deep-clone imported JSON dropping prototype-pollution keys and functions.
export function sanitizeImport<T>(value: T, depth = 0): T {
  if (depth > 12) return undefined as T;
  if (Array.isArray(value)) return value.slice(0, 500).map(v => sanitizeImport(v, depth + 1)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      if (typeof v === 'string' && v.length > 20000) { out[k] = v.slice(0, 20000); continue; }
      out[k] = sanitizeImport(v, depth + 1);
    }
    return out as T;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return 0 as T;
  return value;
}
// Engine argv safety: every arg is a plain string, no shell metachar chaining
// (spawn uses argv array + shell:false in main; this is defense in depth).
export function argsSafe(args: string[]): boolean {
  return args.every(a => typeof a === 'string' && a.length <= 4000 && !a.includes('\0'));
}
export function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
