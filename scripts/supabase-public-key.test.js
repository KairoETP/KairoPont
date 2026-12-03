import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSupabasePublicKey } from './supabase-public-key.mjs';

const url = 'https://project.example.invalid';
const syntheticJwt = (role) => ['header', Buffer.from(JSON.stringify({ role })).toString('base64url'), 'signature'].join('.');
test('the static build accepts only configured public key formats', () => {
  assert.doesNotThrow(() => assertSupabasePublicKey(url, 'sb_publishable_1234567890123456'));
  assert.doesNotThrow(() => assertSupabasePublicKey(url, syntheticJwt('anon')));
  assert.throws(() => assertSupabasePublicKey(url, syntheticJwt('service_role')), /chave publicável/);
  assert.throws(() => assertSupabasePublicKey(url, 'sb_secret_example'), /chave publicável/);
  assert.throws(() => assertSupabasePublicKey(url, ''), /chave pública/);
});
test('preview build can only use explicitly enabled placeholder settings', () => {
  const values = ['https://preview.invalid', 'preview-build-only'];
  assert.throws(() => assertSupabasePublicKey(...values), /chave pública/);
  assert.doesNotThrow(() => assertSupabasePublicKey(...values, { allowPreview: true }));
});
