import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './', // works from any folder of a static site
  worker: { format: 'es' },
  optimizeDeps: { exclude: ['@electric-sql/pglite'] },
  server: { fs: { allow: ['..'] } }, // the SQL and examples are shared with the Python version
  build: { target: 'es2022' },
  test: { include: ['test/**/*.test.ts'] },
});
