// Browser smoke tests: the real index.html + profile.js, served from the repo root,
// reading the synthetic fixture (make_fixture.py) via ?profiles=. Run: npm test
const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: '.',
  timeout: 30_000,
  fullyParallel: true,          // independent tests (fresh browser profile each): run them side by side
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: 'http://127.0.0.1:8771', viewport: { width: 1400, height: 900 } },
  webServer: {
    command: 'python3 -m http.server 8771 --bind 127.0.0.1 --directory ../..',
    url: 'http://127.0.0.1:8771/index.html',
    reuseExistingServer: !process.env.CI,
  },
});
