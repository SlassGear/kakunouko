import { defineConfig } from '@playwright/test';

export default defineConfig({ testDir: './tests', testMatch: '*.spec.mjs', timeout: 60_000, expect: { timeout: 15_000 }, retries: 0, workers: 1 });
