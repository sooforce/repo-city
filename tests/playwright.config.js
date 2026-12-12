import { defineConfig } from '@playwright/test';

// Serves the site exactly as published (CSP and integrity hashes included) and runs it in
// Chromium with software WebGL. GitHub, OSV and the backend are faked in mocks.js.
export default defineConfig({
  testDir: '.',
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: 'http://localhost:4173/',
    viewport: { width: 1440, height: 900 },
    launchOptions: {
      executablePath: process.env.PW_CHROME || undefined,
      args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    },
  },
  webServer: {
    command: 'python3 -m http.server 4173 --directory ..',
    url: 'http://localhost:4173/',
    reuseExistingServer: !process.env.CI,
  },
});
