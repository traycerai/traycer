# Browser tests

Real-browser regressions for the GUI, run by [Playwright Test](https://playwright.dev/docs/intro)
against the fixture pages in `src/__tests__/browser/`. They exist for claims
jsdom cannot decide: **layout** (real boxes, overflow, scroll ranges, anchor
positioning, media queries), **paint** (rendered pixels, contrast,
anti-aliasing) and **input** (hit testing, focus modality, native wheel
scrolling, pointer capture). A claim that state, DOM structure or timers can
decide belongs in a Vitest (jsdom) test next to the component, not here.

```bash
bun run test:browser                                   # every spec
bun run test:browser browser-tests/hover-card.spec.ts  # one file
bun run test:browser --ui                              # Playwright's UI mode
```

CI runs them in `.github/workflows/browser-regressions.yml`, sharded across
parallel jobs, on every PR and push that touches what they depend on (the
workflow's `changes` job lists it). Its `browser regressions` job is a
required check on `main`, so a red shard blocks a merge. A failed shard
uploads the Playwright report, with a screenshot of each failed test. There is
no retry: a test passes on its first attempt, and one that fails and then
passes on a re-run is a defect to fix at its cause.

CI serves the fixture pages bundled (`vite build` and `vite preview`), where a
local run uses the dev server; it also runs two workers per shard, writes a
JSON report. On the dev server a heavy fixture fetches thousands of modules in every test's
fresh context; bundled, the same load takes about a third of the time.
`BROWSER_TESTS_BUNDLE=1 bun run test:browser <file>` runs a spec the way CI
does, and is the first thing to try when a spec is red on CI and green locally.

## How the pieces fit

- `playwright.config.ts` starts ONE Vite server for the whole run (the dev
  server locally, the bundled pages on CI) with
  `vite.browser-tests.config.ts` (the app's config, which also compiles
  Tailwind for the fixtures), and drives the machine's own Google Chrome
  (`channel: "chrome"`; `CHROME_BIN` overrides it). Nothing downloads a
  browser.
- Each test gets a fresh browser context and page. Load a fixture with
  `page.goto(fixture("name"))` from `support/fixtures.ts`.
- `BROWSER_TESTS_PORT` gives a run its own server (and its own Vite cache),
  and `--output=<dir>` its own results directory, so two runs in one checkout
  or two worktrees can go at once. Without `--output` they share
  `test-results/`, which Playwright empties at the start of every run.
- `support/fixtures.ts` holds the helpers every spec may use: `fixture`,
  `centreOf`, `nextFrames` (the wait for "laid out and painted"),
  `waitForFiniteAnimations` and `settledLayer` (waiting out an opened overlay's
  entry motion before measuring or pressing by coordinates), and
  `chromeLaunchOptions` (a spec's extra Chrome flags, on top of what every
  test's Chrome starts with).

- `support/electron-app.ts` opens a fixture page in the desktop package's own
  Electron instead, for claims about the engine the app ships: Electron's zoom
  (`pierre-tree-zoom.spec.ts`), or a fault of that Chromium version Chrome
  doesn't show (`chat-panel-drag.spec.ts`). `ELECTRON_OVERRIDE_DIST_PATH` names
  the folder of an Electron that is already unpacked, so nothing is downloaded.

## Time

Every shard reports its tests' times as JSON (`browser-results-<shard>` on the
run), and two things read them:

- **A per-test budget of 20 seconds** (`scripts/browser-test-budget.ts`). A test
  over it fails its shard. On a clearly slow runner the budget grows by as much
  as the shard's other files took longer than usual, to 36 seconds at most. Cut
  what the test waits on first. If the time is the claim, name the test in
  `test-budget-allowlist.json` with the reason.
- **The shard plan** (`scripts/browser-test-shard-plan.ts`), which deals whole
  spec files out by `test-timings.json`, so the shards finish together. When a
  run's slowest shard is well above its median one, refresh the timings;
  `scripts/browser-test-timings.ts` says how. A stale file costs balance, never
  coverage.

## Writing a test

- **Wait for a condition, never for time.** Use `expect(locator).toHave…`,
  `expect.poll`, or `page.waitForFunction`. A fixed sleep is either too short
  on a loaded runner or wasted everywhere else. When a negative claim needs a
  window ("nothing happens"), wait for the positive event that proves the
  gesture landed, then assert the negative; with no such event, count frames
  (`nextFrames`). `page.waitForTimeout` is for a pause that is itself the claim:
  a wheel 100ms after a send, a finger's pace.
- **A module a spec imports in the page** (`import("/src/stores/tabs/store.ts")`)
  is found by its literal path and built as an entry of the bundle, sharing the
  page's instance. Write the path as a literal, or the bundle will not have it.
- **Real input by coordinates when hit testing is the claim.** `page.mouse` and
  `page.keyboard` dispatch trusted input through Chrome. A locator `.click()`
  first waits until the element itself is the hit target, which is wrong when
  the test is about what sits on top of it: use `centreOf(locator)` and
  `page.mouse.click(x, y)`.
- **Emulation**: set the viewport and device scale with `test.use` or
  `page.setViewportSize`, and media with `page.emulateMedia`. For a mid-test
  device-pixel-ratio switch, or any other DevTools command, open
  `page.context().newCDPSession(page)`. Chrome flags (a fine hovering pointer,
  for instance) go through `test.use({ launchOptions:
  chromeLaunchOptions([...]) })`; assert the premise they create positively
  before relying on it.
- **One load per configuration.** A fixture that exposes a probe (for example
  `window.__layoutCanvasProbe`) switches variants live: prefer that to a fresh
  page load per variant. The heavy fixtures boot most of the app from
  unbundled modules, so every load costs seconds. The layout editor specs
  share one page across a file's tests (`sharedPage` in
  `support/layout-editor/pages.ts`), reset it through the probe before each
  test, and turn tracing off, which a context shared across tests cannot
  survive. The reset is the canvas probe's `restoreLoadState`: everything a
  test can change live, the seeded tabs' order and active tab included, goes
  back there, so a new live setter needs its undo there too. Otherwise a test's
  result depends on the tests that ran before it on the page.
- **A shared page keeps its tests in one worker.** The config is
  `fullyParallel`, so Playwright hands a file's tests to any worker, and every
  worker that gets one boots its own copy of a shared page. `sharedPage` pins
  its group with `test.describe.configure({ mode: "default" })`, and a file
  that shares a page through a worker-scoped fixture (the canvas pages in
  `support/canvas-geometry.ts`, the tree-zoom spec's Electron app) says the
  same at its top.
- **One test per claim**, named for the claim. Playwright shards and
  parallelises by test, so a long phase list split into tests finishes sooner
  and reports each red separately.
- **Measure production, not the fixture.** A fixture that reimplements a
  production decision (a spacing rule, a grouping wrapper) makes the test
  prove the copy. Import the production component or function instead.
