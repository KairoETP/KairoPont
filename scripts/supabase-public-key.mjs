const PREVIEW_URL = 'https://preview.invalid';
const PREVIEW_KEY = 'preview-build-only';

export function assertSupabasePublicKey(url, key, { allowPreview = false } = {}) {
  if (allowPreview && url === PREVIEW_URL && key === PREVIEW_KEY) return;
  if (url === PREVIEW_URL || !url || !key) throw new Error('Configure a URL e a chave pública do Supabase.');
  if (/^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(key)) return;
  try {
    const [, payload, signature, ...extra] = key.split('.');
    if (signature && !extra.length && JSON.parse(Buffer.from(payload, 'base64url')).role === 'anon') return;
  } catch { /* reject invalid and privileged keys without logging them */ }
  throw new Error('Use apenas uma chave publicável ou anon do Supabase no frontend.');
}
