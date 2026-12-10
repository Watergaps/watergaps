---
description: Pre-commit testing and deployment rules for the watergaps repository.
---

# Watergaps Agent Guidelines

## Always Run Tests Before Committing

Before running `git commit`, run the relevant test suites and confirm they pass:

- **Page scripts (`index.html`, `profile.js`, `wgp-core.js`, `tests/js/`):**
  - `node --check wgp-core.js` and `node --check profile.js`
  - `node --test tests/js/core.test.js tests/js/inline.test.js`
  - Playwright browser tests in `tests/e2e/` (`npm test`, or a targeted spec during iteration followed by the full suite before committing)
- **Pipeline (`tools/wgprofile/`):**
  - `pytest -q` in `tools/wgprofile/`

Do not commit if tests fail or have not been run for the changed area; if a test suite genuinely cannot be run, report that explicitly and wait for user direction before committing.

## Cache-Buster Query Strings

When modifying `profile.js` or `wgp-core.js` for deployment to `main`, check the `?v=` query strings in `index.html` and bump them (e.g. `YYYY-MM-DD.N`) so returning visitors do not keep stale cached scripts.

## Cross-Platform Test Paths

In Python tests, compare relative file paths using `.as_posix()` rather than `str(path)` so assertions pass on both Windows and Linux CI.
