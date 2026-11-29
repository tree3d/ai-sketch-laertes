import js from '@eslint/js';
import tseslint from 'typescript-eslint';
export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // Keep the gateway reference receiver unchanged; it intentionally probes with empty catches.
  {
    files: ['apps/server/src/vendor/mailbox-receiver/index.ts'],
    rules: { 'no-empty': ['error', { allowEmptyCatch: true }] },
  },
);
