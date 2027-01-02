# AGENTS.md

Read with the repo root guide and `clients/gui-app/AGENTS.md`.

## Purpose and boundary

The website's shell: gui-app in a plain browser tab, on a computer or a phone.

May: mount `<TraycerApp />` with a web `IRunnerHost`; decide what is baked into
the page. Must not: use a Capacitor or Electron package, hold a secret, or
answer a server call itself. The computer list, every server call and the
device-flow loop are `clients/shared/host-client/in-page-runner-host.ts` and
`clients/shared/auth/in-page-device-flow.ts`, shared with the phone.

## Key files

- `src/index.html` holds the loading screen, in plain HTML and CSS. React
  removes it with its first render.
- `src/main.tsx` imports nothing of the app. It sends a person who is surely
  signed out to the sign-in page (`src/signed-out-start.ts`), else it loads
  `app.tsx`, and says so on the loading screen when that fails. It never reloads
  by itself.
- `src/app.tsx` is the real start. Every flag gui-app reads is set here, before
  the first render, `setWebApp(true)` first.
- `src/web-runner-host.ts` is `IRunnerHost`. Never set `window.runnerHost`, and
  never add a member named `menu`, `windows`, `appUpdates`, `power`, `support`
  or `globalShortcuts`: gui-app reads each as "this is the desktop app".
- `src/web-notifications.ts` decides, across all open tabs, which one tab shows an
  alert. It follows the desktop main process's rules
  (`clients/desktop/src/electron-main/notifications.ts`).
- `src/crash-reports.ts` starts crash reporting, with the phone's strict rules
  (`clients/shared/crash-reports/`). Only `app.tsx` may import it: `main.tsx`
  stays free of the crash library.
- `scripts/start-files.ts` joins what the app always loads first into about a
  hundred files, in running order, cut where a release moves few of them.
- `scripts/shipped-config.ts` holds the web app's own addresses. Those every
  shell shares are in `clients/gui-app/vite/shipped-backends.ts`.

## Rules

- A computer's pass (`hostTokens`) stays in memory, never in browser storage.
- A computer's first-seen keys stay in IndexedDB (`src/host-key-pins.ts`) after
  sign-out. If the database cannot open at startup, remember them in this tab
  until reload. A later storage failure must never reset trust. Refuse a
  changed static key until the person types the code the computer shows.
- The sign-in is the slot shared with the dashboard
  (`clients/shared/auth/web-session/`). Never keep a second copy.
- Anything new kept in browser storage for one person is removed at sign-out:
  `clients/gui-app/src/lib/auth/web-sign-out-cleanup.ts`, unless a gui-app
  bridge already does it.
- Anything for development only is a dynamic `import()` behind
  `__TRAYCER_WEB_CONFIG__.devHost`, read directly: only that expression becomes
  a literal, which is what lets a shipped build drop the code.
- The page's safety headers are `scripts/page-headers.ts`, the only copy. Vite's
  servers send them, and a build writes them to `page-headers.json` for the
  server that serves it. No inline script in the page: the policy refuses it.
  The import map is the one exception, and the build puts its hash in the
  policy.
- `app-assets/`, not `assets/`: the dashboard serves `/assets/*` on the same
  address.
- The oldest browsers are in `clients/mobile/platform-floor.json`, for every
  shell.

- The published files hold no source map: they exist only in a build that
  uploads them, and `scripts/no-source-maps.ts` fails it when one is left.

## Commands

`TRAYCER_WEB_ENV` is `dev`, `staging` or `production`. Unset, `bun run build`
builds for `production` and everything else runs as `dev`.

- `make dev-gui-app` in the internal repository runs this shell against a local
  stack.
- `TRAYCER_WEB_ENV=production bun run --cwd clients/web dev` runs it against the
  production servers at `http://localhost:5317`, one fixed address so that the
  sign-in server can allow it.
- One test file: `bunx vitest run <path>` from `clients/web`.
- `node scripts/start-size.mjs dist` prints what a finished build downloads
  before its first screen. `scripts/check-web-build.mjs` fails a build that
  passes the ceiling. Keep a part that is not on the first screen out of it:
  list it in `clients/gui-app/src/components/late-parts.ts`.
