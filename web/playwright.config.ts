import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: 3,
  timeout: 40_000,
  use: { baseURL: 'http://localhost:4183' },
  webServer: { command: 'npx vite preview --port 4183 --strictPort', url: 'http://localhost:4183', reuseExistingServer: false },
  projects: [
    { name: 'chromium', use: devices['Desktop Chrome'] },
    { name: 'firefox', use: devices['Desktop Firefox'] },
    { name: 'webkit', use: devices['Desktop Safari'] },
    { name: 'phone', use: devices['iPhone 13'] },
  ],
});
