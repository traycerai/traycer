# AGENTS.md

Read with the repo root guide and `clients/gui-app/AGENTS.md`.

## Purpose and boundary

Thin Capacitor shell around the shared `gui-app` (iOS + Android). Dev loop is
Simulator/emulator against a Mac dev slot; shipped builds
(`TRAYCER_MOBILE_ENV=staging|production`) use remote-host discovery and go out
through TestFlight (internal repo `release-mobile-ios.yaml`; runbook in the
internal `docs/mobile/AGENTS.md`).

May: mount `<TraycerApp />` with a mobile `IRunnerHost`; bridge
browser/secure-storage/native-HTTP; adapt the shared GUI for safe areas and
touch in mobile-only CSS. Must not: change or duplicate the RPC protocol, host
lifecycle, authn, cloud UI, or the dev-slot allocator.

## Layout invariants

**One layout, every device — in the installed app.** The installed app is a
phone-layout product on iPad as much as iPhone — by product decision, not by
measurement. This same entry is also served to a plain browser tab (the
launcher's `gui-app` stream), and that tab is **not** phone-only: it decides
by width like any other window, so `make dev-gui-app` still shows the desktop
layout in a wide browser. Two pieces hold the native side, and both have to
move together or the app half-changes shell:

- `src/web/main.tsx` calls `setPhoneLayoutOnly(Capacitor.isNativePlatform())`,
  and `useIsMobileViewport()` reads that before it consults a media query. It
  is set from the same check as `isMobileApp()` but is deliberately a separate
  flag: `isMobileApp()` stays product-only (store copy, the single-composer
  draft model) and decides no layout anywhere.
- `main.tsx` loads one of two stylesheets off that same check, before the
  first render. `src/web/index.css` is the shared entry with the real
  breakpoints, and is what the browser tab gets. `src/web/index.native.css`
  imports it and pushes every Tailwind breakpoint out of reach, so `md:` and
  `lg:` utilities cannot paint desktop controls over the phone shell at tablet
  widths. The comment there explains why it is a sentinel value and not
  `--breakpoint-*: initial`. Raw `@media` rules outside Tailwind are reached
  by `scripts/phone-tier-css.ts`: it repeats a line-anchored
  `@media (max-width: 767px)` or `@media (pointer: coarse)` block under
  `.traycer-phone-layout-only`, the class `main.tsx` puts on `<html>`, so
  those tiers apply at every width. Any other raw query is not reached: key it
  on the resolved layout, or override it in `index.native.css`.

The phone shell is the same at every width; what the width earns is read by
one rule, `lib/layout/mobile-layout-form.ts`: level 1 (the tasks) as the
drawer, the desktop strip's rail or the expanded strip; level 2 (a task's
tiles) as a drawer, a menu under the current item's name or a
column beside the content; and one or two content tiles. The installed app
opens the task tile drawer from the side; the task drawer remains reachable
by swipe when the strip is visible. Where a task's
column fits, the person can fold it into the menu and back
(`mobile-tile-column-store.ts`), as they collapse the strip. Text and page
width caps from the desktop layout are lifted in `index.native.css`. A touch
stylus makes the emulator and pen phones report `(pointer: fine)`, so the
installed app treats its pointer as coarse by decision (`use-coarse-pointer.ts`,
the `pointer-*` variants in `index.native.css`).

A window under 560px tall in landscape has room for little else, so the
`max-md:short-landscape:` variant keeps the chat transcript and the home composer
visible there: the composer draws its one-row form at rest and the stacked
surfaces above it give way.

Both platforms rotate freely, tablets as well as phones. iOS lists all four
orientations in **both** `Info.plist` and `Info-Dev.plist` (Debug builds use the
latter), and omits `UIRequiresFullScreen`, so an iPad can also give the app a
Split View or Stage Manager window: layout reads the width it gets, never a
device. Android sets no `android:screenOrientation`.

## Platform floor

`platform-floor.json` is the one place the oldest WebViews the app runs on
are set: iOS 17.4 (a WKWebView is the Safari of its iOS) and Android System
WebView 119. Raise it there and nowhere else.

- `vite.config.ts` lowers the bundle's syntax to it, and
  `capacitor.config.ts` gives Android's `minWebViewVersion` from it. Below
  that WebView, Capacitor opens `src/web/public/start-failure.html` instead
  of the app. That page runs no app code, and its script is ES5.
- The places that cannot read the file are held to it by
  `__tests__/platform-floor.test.ts`: the iOS deployment target in all four
  configurations of `project.pbxproj`, the major of `Package.swift`'s
  platform (`cap sync` rewrites that file from the project's target), and
  the page's `data-minimum-webview`.
- The lint holds the bundle's code to it (`eslint/platform-floor-compat.mjs`,
  in the gui-app, shared, mobile and protocol lint configs). An API above the
  floor is an error unless it is on that file's guarded list, with the guard
  named.
- `android/variables.gradle`'s `minSdkVersion` is a native floor (the barcode
  scanner's), separate from the WebView's.

## Host and auth invariants

- No bundled local host — `onLocalHostChange` emits `null`, never transitions.
  `vite.config.ts` injects exactly one `kind: "remote"` directory entry from
  the selected dev slot; never hard-code ports.
- Sign-in is the OAuth device flow. The approval page opens in the in-app
  auth sheet (`src/auth-sheet.ts`: ASWebAuthenticationSession / a Custom Tab,
  sharing the browser's cookies; sign-in only, every other link goes to the
  browser app). The return signal is payload-free (the foreground-resume edge,
  the sheet's completion, or the return link's `appUrlOpen`, all via
  `IRunnerHost.onAuthCallback`); polling must complete sign-in even with no
  signal. The return scheme comes from the
  baked config (`returnScheme`): `traycer://` as checked into both native
  projects, re-stamped to `traycer-staging://` (with bundle id
  `ai.traycer.app.ios.staging`) by the iOS staging release lane so the two
  lanes coexist on one device.
- Native HTTP (CapacitorHttp) keeps auth requests out of WKWebView CORS — and
  replaces the transport User-Agent, so anything identifying the device must be
  self-reported in a request body, not read from headers.
- Signs in as the `"mobile"` client kind (`DEVICE_FLOW_CLIENT_ID` in
  `src/mobile-runner-host.ts`), which labels the session, keys the approval
  page's copy, and gates push-token registration. Requires an authn deployment
  that accepts `"mobile"` — a production app release must trail the production
  authn deploy (release checklist carries the probe).
- A refresh saves its one-time rotation code (`src/rotation-code.ts`) before
  the request leaves, so a retry after a lost reply replays the committed pair
  instead of signing the person out. Failing storage never holds a refresh
  back: the code is sent from memory, and one that cannot be read is read again
  for about a second only.
- Push tokens bind to the login session (`/api/v3/user/push-tokens`); sign-out
  unregisters via `.../remove` — plain sign-out is local-only and revokes
  nothing server-side.

## Key files

- `src/mobile-runner-host.ts` — `IRunnerHost`, device flow, secure token store.
- `src/push-registration.ts` — push permission/registration/tap-relay,
  platform-agnostic; platform only picks `pushRegistrationTarget`. Also backs
  the `IRunnerHost.pushPermission` capability the Settings row reads.
- `src/web/main.tsx` — mounts the shared GUI.
- `capacitor.config.ts` — read by `cap sync`, which the release lanes run with
  `TRAYCER_MOBILE_ENV` set. A staging build marks its page inspectable there;
  a production build must not. No build writes plugin calls to the system log
  (`loggingBehavior: "none"`): Capacitor's default logs their results in a
  debug build, values read from secure storage included.
- `src/sentry.ts` — crash-reporting options; `main.tsx` inits `@sentry/browser`
  with them first thing. The DSN is `TRAYCER_MOBILE_SENTRY_DSN` at build time
  (`""` = off, the local default); sourcemaps are emitted only when
  `SENTRY_ORG` / `SENTRY_PROJECT` / `SENTRY_AUTH_TOKEN` are all exported, and
  the upload plugin deletes them before `cap sync` copies `dist/web` into the
  app. The release is `traycer-mobile@<VITE_APP_VERSION>` on both platforms,
  from one helper, `mobileSentryReleaseFromEnv` (`scripts/sentry-upload.ts`;
  an upload without the version fails the build): baked as `sentryRelease`
  and set explicitly at `init`, upload or not, and handed to the native SDKs
  by `capacitor.config.ts` at `cap sync`, so the two layers cannot disagree.
  After `init` the native shells tag each event with the `commit` of the
  checkout a shipped bundle was built from, and add Sentry's standard
  `device`, `os`, `app` and `browser` contexts from the Device and App
  plugins: model, maker, emulator, system name and version, WebView version,
  bundle id, version and build number. Never the device's name or an
  identifier. Push registration failures keep exactly these fields on their
  otherwise closed report. The SDK's `fetch` breadcrumbs miss every request
  the shell sends natively (each `redirect: "manual"` fetch, the environment
  transport), so `nativeRequest` records those itself in the same shape, on
  the native platform only. Every trail URL is then cut to its origin
  (`projectBreadcrumb`, `src/report-egress.ts`): a path names the person, team, environment,
  organisation or session it acts on, and no list of route words can tell a
  word from a value in a parameter's place. The router keeps an in-memory
  history, so the trail has no navigation entries. A tap or a keystroke is
  named by its element's tag and `data-testid` and its ancestors'
  (`tapTargetOf`), never by the SDK's own description, which adds each
  element's `aria-label` and `title`, where a task's name can be.
  The bar for what a phone report carries, set by the product owner: never
  an email address, a credential or secret (what the shared scrub catches),
  a raw object dumped into a report, or the path and query of a trail URL;
  always an error's own wording as written - code names, file names,
  numbers, versions and opaque internal ids - with the trail, the build and
  phone details, and the tags the app's own code sets. The phone's only way
  out is its transport (`src/report-egress.ts`), wherever this entry runs
  with a DSN - the installed app, and the dev browser tab when a developer
  exports one: every envelope is rebuilt there from named fields, so a field
  nobody listed (the user, request headers, an extra object) never leaves.
  Release and environment come from the baked config, the build and phone
  details from what the shell approved, names (breadcrumb categories,
  mechanism types, drop reasons, `push.failure`) only from fixed enums, and
  frames only from files of the exact `/assets/<name>-<hash>.js` shape the
  build emits on the app's own origin. Free text (`src/report-text-mask.ts`)
  keeps its wording, with the shared credential redaction applied and emails
  in any script masked, under a length cap; a console line gui-app's logger
  wrote keeps only its record's labels (source, level, message, an error's
  name and message). `beforeSend` and `beforeBreadcrumb` run the same
  projections first, then the shared scrub. `beforeSend` alone also reports a
  page rejection whose reason is not an Error by its type, as the worker
  does: only it sees the reason. The installed app adds
  `webWorkerIntegration` after `init`, which is what makes gui-app report the
  epic runtime worker's failures (`worker-error-reports.ts`: it opts each
  worker in, then reports its debug ids, reduced rejections and bridge
  `fatal` from a closed set of fields); the desktop and the dev browser tab
  add none, so their workers never even register. Uploading builds stamp
  worker chunks with debug ids too (`worker.plugins`,
  `scripts/sentry-upload.ts`), so the page build's upload sends their maps
  and its cleanup deletes them.
  Each report also names the screen in front: gui-app calls
  `IRunnerHost.reportVisibleScreen` whenever it changes
  (`VisibleScreenPublisher`; inside a task, the tile in use: of two side by
  side, the one last touched), and
  `approveVisibleScreen` (`src/sentry.ts`) sets the `screen` tag, one fixed
  word, and for a canvas the `screen_details` context, `boards` and
  `live_boards` only. Leaving a screen replaces both: the counts are cleared
  before the tag changes and set after it, so no report pairs a screen with
  another's counts. In the installed app
  the page's scopes forward every tag, context (not `device`, `os`, `app`,
  which native owns) and trail entry to the native SDKs through the
  `TraycerCrashContext` plugin (`src/native-crash-context.ts`, after
  `@sentry/capacitor`'s `scopeSync.js`), fire and forget. The trail entry
  forwarded is the one `beforeBreadcrumb` returned; the native allow-lists
  keep it whole when its category is one of `PAGE_BREADCRUMB_CATEGORIES`.
  Every event and breadcrumb passes the shared scrub
  (`clients/shared/platform/sentry-scrub.ts`, the same hooks the desktop
  renderer installs) - not optional, the link-login code rides in a query
  string. `@sentry/browser` and NOT `@sentry/capacitor`, deliberately - the
  header comment in `src/sentry.ts` has the version-carrier reason. App runs
  are counted once, as `@sentry/capacitor` counts them: on Android by the
  native SDK, so the page there keeps no sessions (`pageCountsAppRuns`); on
  iOS and in the dev browser tab by the page's sessions, one per page load.
- Native crash reporting - Sentry's own native SDKs, added directly beside
  the page's: iOS `Sentry` (static, on the App target; pinned exactly) in
  `ios/App/App/CrashReporting.swift`, started from `AppDelegate` before the
  bridge; Android `sentry-android-core` (pinned exactly in
  `android/app/build.gradle`, no NDK) in `NativeCrashReporting.java`, started
  from `TraycerApplication` in every app process (main and `:hostpage`),
  with its allow-list in `CrashReportProjection.java`. Their settings are
  `plugins.TraycerCrashReporting` in `capacitor.config.ts` (`dsn`,
  `release`, `environment`, `commit`), computed by the page's own helpers so
  both layers report alike; an empty `dsn` is off. Errors only: crashes and
  freezes (iOS: app hangs over 2 s and watchdog terminations; Android:
  ANRs from Android's own exit record from Android 11 and native crashes
  from it from Android 12, read at the next launch by the main process only,
  and below Android 11 ANRs from a watchdog in every process), and on
  Android the app runs as sessions, counted by the main process with the
  SDK's distinct id cleared, so no session carries its installation id; a
  page restart in use, which ends the app, leaves the SDK's crash marker so
  the next start closes its run as crashed (`markRunCrashed`), and one in the
  background, where the SDK's 30 s timer may already be ending the run, leaves
  the run as the SDK closes it. No
  sessions on iOS (every sentry-cocoa session carries its installation id,
  stable per install), and no tracing, replay, screenshots, network
  breadcrumbs or client reports. Android's main process tells an exit of
  `:hostpage` apart by its record's time (`isHostPageExit`) and reports it as
  `screen: host_page`, without the main page's `screen_details`, `browser` or
  forwarded trail; the SDK still lets it close the main process's previous
  session, which it decides from the exit's hint alone.
  `beforeSend` rebuilds every event from an allow-list: the exception's type,
  its wording and the stack, threads with their names, the page's approved
  `device` / `os` / `app` fields plus the memory readings the SDK takes
  (Android: `memory_size`, `free_memory`, `low_memory`), the `commit` and
  `webview` tags, what the page forwards through `TraycerCrashContext` (iOS
  `CrashContextPlugin.swift`, Android `CrashContextPlugin.java`, main process
  only) by its shape - the `screen` tag, one fixed word, the `browser` and
  `screen_details` contexts, numbers and short fixed strings
  (`screen_details` only beside the `canvas` screen, since the scope saved on
  disk keeps tags and contexts apart), and its trail
  entries whole - lifecycle breadcrumbs, binary paths cut to the file name, and
  `sdk.settings.infer_ip: "never"` (without it Sentry stores the IP of an Apple
  event; Android's SDK sends no such setting and no IP is stored for its
  events). They meet the page's bar above this way: native crash wording and
  thread names are sent as written, with email addresses in any script masked as
  `<email>`, and nothing else masked: our own native code keeps credentials,
  object dumps and URL paths out of its messages, and the SDK's and the
  platform's wording is sent as it is. A lifecycle breadcrumb, live or
  persisted, leaves only with one of the SDK's states or a class-name `screen`,
  and the type, level and time the SDK gives it. Each change in memory pressure
  the app sees is a `memory.pressure` entry, so a report shows whether the
  system warned before it ended the app or its page, how early and how hard:
  only its time and `level` leave (iOS: `normal`, `warning` or `critical`, from
  a dispatch source; Android: the `onTrimMemory` level, all but
  `TRIM_MEMORY_UI_HIDDEN`). The SDK's own `LOW_MEMORY` entry names no level
  and does not leave. A fingerprint leaves only from
  a fixed list: the web view report's, built from its own checked tags, and on
  Android also the SDK's own ANR fingerprints. Keep it closed: a field it does
  not name never leaves the phone, save one exception on Android, whose
  serializer adds `sdk.packages` and `sdk.integrations` (the SDK's own module
  names, the same in every install) after `beforeSend`. One more report,
  `Web view content process ended: <screen>` (iOS adds ` (in background)`;
  Android adds what it states and the app's state, e.g. ` (crashed)` or
  ` (killed, in background)`) at level
  error with tags `webview` (`main` / `host_page`), `screen` and `app_state`
  (`in_use` / `background`; Android adds `render_process`: `crashed` /
  `killed`), grouped by platform, screen and those states, when a web view's
  content process dies. iOS states no reason, and counts an end as in the
  background when it is reported while the app is in the background, or within
  10 s of the app's return from it (iOS reports a process it reclaimed while the
  app was suspended only once the app is back) unless the main page has called
  `TraycerCrashContext` since that return, which shows its process was alive
  after it; so an end in use within those 10 s before the page has called, and
  any such end of the host page, which never calls, reads as background. The
  host page's report drops the main page's `screen_details` and `browser` and
  keeps its trail. Android counts it as in the background when the activity
  showing the web view (`MainActivity`, or `HostPageActivity` in `:hostpage`)
  is not resumed as the callback runs: Android calls it at once. Before the
  page names a screen the report's is `unknown`, and `:hostpage`'s is always
  `host_page`. Recovery is what it was
  (iOS: `SandboxNavigationGuard` forwards to Capacitor's handler,
  `HostPageViewController` closes the page; Android:
  `WebContentProcessGoneListener` lets WebView end the app as before, and
  `HostPageActivity` closes the page). On Android the process ends right after
  the callback (WebView ends the app; the host page ends `:hostpage`), so
  `WebContentProcessGone.java` writes the report, already projected, into that
  process's SDK envelope cache, and its next start (the app's, or the next host
  page's) sends it. WebView's abort after a crash, a native crash on Android
  12+, is always dropped. `:hostpage` keeps its own SDK cache folder. Native
  stacks are unreadable in Sentry
  unless the release lane uploads the archive's dSYMs (Release builds
  `dwarf-with-dsym`) and the R8 mapping under the UUID it passes as the
  Gradle property `sentryProguardUuid` (the manifest's
  `io.sentry.proguard-uuid`; empty in local builds).
- `src/web/index.css` — its `@source` for `gui-app` is required or shared
  utility classes vanish from the bundle. `mobile.css` — mobile-only overrides.
- `scripts/dev-run.ts` + `dev-ios.ts` / `dev-android.ts` — slot-consuming
  live-reload launchers (Android adds `adb reverse` tunnels).
- `ios/`, `android/` — generated Capacitor projects: keep the generated
  structure authoritative; reapply only small reviewed native deltas.
- iOS share extension — `ios/App/ShareExtension/`, a native sheet over
  `src/share/`, the app's own transport run in a web view nobody sees.
  `vite.share.config.ts` builds that into the gitignored
  `ShareExtension/Generated/share.js`; the Xcode build fails without it, and
  `sync:ios` and the iOS dev launchers build it. It sends to the chat's
  computer itself, since the app may not be running, and says "Sent" only once
  that computer accepted the message. A share without an answer is kept and
  offered again with the same `messageId`, which a computer adds once.
  The sign-in reaches it through three keychain items in one shared group,
  `<team prefix><app id>.share` (`src/shared-sign-in.ts`,
  `ios/App/Shared/SharedKeychain.swift`); the app's own item stays the
  authority, and both refresh with one rotation code. Tracy is offered only
  while she is on for this phone, is found from the account on each send, and
  is the only conversation the app donates to iOS.
- Quote from the selection menu — `ios/App/App/QuoteEditMenuWebView.swift`
  (the edit menu, iOS 16+) and
  `android/.../QuoteActionModeWebView.java` (the selection action mode,
  installed by the app's override of `capacitor_bridge_layout_main.xml`).
  Both raise the `traycerQuoteSelection` window event; gui-app's
  `use-native-quote-request.ts` reads the selection and quotes it under the
  desktop button's rules. The native side never sees the selected text.

## Commands

```bash
bun run --cwd clients/mobile build:web | sync:ios | sync:android
bun run --cwd clients/mobile dev:ios -- --slot <slot>      # dev:android
```

Use the narrow local checks in the root `AGENTS.md`: from
`clients/mobile`, run `bunx vitest run <path>` for one test file or
`bun run compile` to diagnose a mobile compile failure.

Normal entry points live in the internal repo: `make dev-gui-app` then
`make dev-ios` / `make dev-android` (resolve the worktree's slot, install,
connect live reload). React/CSS hot-reloads; native/config changes need a
rebuild. Run `sync:android` before invoking `./gradlew` directly — tracked
Gradle files embed install-layout hashes that go stale.

## Android notes

- `adb reverse` gives the emulator the Mac's `localhost` ports — no `10.0.2.2`
  anywhere in app code; re-run the launcher after a host restart.
- `androidScheme` is `http` for iOS parity; changing it after installs exist
  wipes origin-scoped storage.
- `google-services.json` is gitignored ops config; its absence is the supported
  default (build succeeds, push registration rejects and is swallowed).
- `POST_NOTIFICATIONS` must stay declared in the app manifest or Android 13+
  denies without ever prompting.
- Below WebView 140 Capacitor's `SystemBars` pads the WebView's parent view
  natively, so the system-bar bands show that view, not the page.
  `src/window-background.ts` reads the colour at the page's top and bottom
  edges, paints the status bar's band and the others through
  `WindowBackgroundPlugin.java`, and sets the bar icon style from the top one.
  From WebView 140 the page runs edge to edge and `#root` pads for the bars, so
  the same read paints `#root`'s side strips instead.
- `proguard-rules.pro` strips `Activity.setRequestedOrientation` so no plugin
  activity can lock the rotation Play checks for. A new orientation lock in
  native code is removed in release builds the same way.

## Working rules

- Import shared contracts; never redefine them. Unsupported capabilities are
  explicit no-ops/nulls on `IRunnerHost`.
- Platform differences live in the native projects, launcher scripts, or
  `pushRegistrationTarget`; the shared GUI branches on
  `getMobileAppPlatform()` only where it must match the phone's own native
  controls or behaviour (the browser tile's touch selection and menus, the
  row swipe tray).
- Root type-safety rules apply. Tests under `__tests__/`, native plugins mocked
  at the package boundary.
