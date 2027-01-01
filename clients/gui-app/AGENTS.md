# AGENTS.md — clients/gui-app

GUI renderer for Traycer. Read with repo-root `AGENTS.md`. Treat as a normal
browser React app unless the task needs native/desktop integration.

**Stack:** Vite, React, TS, TanStack Router (file-based) + Query, Zustand,
Tailwind v4, shadcn/ui, Vitest + Testing Library.

## Commands

```bash
# from clients/gui-app/
bun run dev
bun run lint:files <paths>   # the files you changed; CI runs the whole-project lint
bunx vitest run <path>       # one test file; CI runs the suite
```

After .ts/.tsx changes, run react-doctor on the changed files only (manual; not
in pre-commit): `bunx react-doctor@latest . --verbose --diff <base> --offline
--no-score`. `bun run react-doctor` scans the whole project. Not `npx`: npm
refuses this workspace's `yaml` catalog override (`EOVERRIDE`).

After making changes, lint the files you changed with `bun run lint:files
<paths>` and fix all errors. `@shadcn/lint` runs there and reads
`components.json` and `src/index.css`, so its errors name this app's real
variants, sizes and tokens — the fix is in the message. Don't run `bun run
lint`, `test` or `build` here, and run `compile` only to diagnose its failure:
each is a whole-project run (the lint needs about 9 GB whichever files you
touched). The commit hook lints and compiles, and CI runs all four (see the
root `AGENTS.md`).

**A `shadcn/no-restyle` error is answered in `src/components/ui/`, not in
`eslint.config.mjs`.** Every design-system component has a CONTRACT in that
config saying what a call site may still write on it — usually `layout` and
nothing else, because a call site PLACES a component and the component owns how
it looks. The fix for "`px-3` is not allowed on `<Button>`" is a size; for a
colour, a variant; for a header band, a `layout` prop. Add the variant, migrate
the sites that were hand-rolling it, and delete their classes. Widening a
contract is the last resort and has one test: the reason has to be a fact about
the SITE, not about the component — if it generalises, it should have been a
variant. A treatment that is genuinely one file's own goes in
`restyleExemptions`, one entry per file, `allow` keyed by the contract it opens
and the reason written above it.

**Commits:** nothing needs running by hand before a commit — repo-root
`pre-commit` already runs the affected checks (see root `AGENTS.md`), and
`lint:files` above is feedback while you work, not a gate. Tests are CI, not
the hook. `react-doctor` stays manual (not hooked).

## Map

| Path                          | Role                                                                   |
| ----------------------------- | ---------------------------------------------------------------------- |
| `src/routes/`                 | File-based routes                                                      |
| `src/components/`             | App UI; `components/ui/` = shadcn primitives (compose, don't rewrite)  |
| `src/stores/`                 | Zustand (UI/client state only)                                         |
| `src/hooks/`                  | App hooks (`hooks/<ns>/use-<verb>-<noun>-{mutation,query}.ts`)         |
| `src/lib/query-keys/`         | Central query/mutation key builders                                    |
| `src/lib/commands/`           | Command palette sources + `actions/` (palette and UI call the same fn) |
| `src/stores/epics/open-epic/` | Per-epic Y.Doc projector — read code/tests before changing             |
| `src/providers/`              | App-wide providers                                                     |

Generated — don't hand-edit: `src/routeTree.gen.ts`, `dist/`, `.tanstack/`.

## Non-negotiable rules

- **`cn(...)`** from `@/lib/utils` for all composed `className`s. No template
  literals / `+` / `.join(" ")`. Static single strings OK.
- **Fluid layout sizing** — `w-full`, `max-w-*`, viewport caps. No fixed px/rem
  for layout surfaces (icons / touch targets OK). Two recorded exceptions,
  where the pixel size is the thing being decided rather than a layout
  choice:
  - The layout inspector is 380px wide (`layout-editor.css`), always under
    `max-width: 100%`. It is an instrument panel like DevTools: a fluid width
    would change the measured width of the specimen stage, which is the thing
    the user is judging.
  - The phone shell's level-2 column (`MobileLevel2Column`) is 256px or 220px
    wide, the answer of `lib/layout/mobile-layout-form.ts`. That resolver is
    a width BUDGET: the pane keeps its 384px minimum and the column takes
    what is left up to the bots sidebar's measured 256, down to the 220 that
    still shows a row's name, and draws nowhere the budget does not hold.
    The strip beside it is budgeted the same way from its own px tokens. A
    fluid column would make the pane's width a function of the column's
    content and void the thresholds `mobile-layout-form.test.ts` holds.

  A new fixed-px layout width needs the same kind of argument.
  (The previous entry named `panels/layout/status-bar-preview.tsx`, deleted
  with the legacy Layout page.)

- **Safe area** — never write `env(safe-area-inset-*)`; `index.css` owns the
  only reads, bar `vite/launch-cover.css`, which is drawn before it loads.
  `#root` reserves the top and both horizontal insets app-wide
  (landscape is supported, so the sensor housing can be on either side), which
  makes every in-flow surface safe with no code of its own. Those edges have no
  opt-out, for content and surface backgrounds alike. What is left to a
  surface: the bottom edge (`pb-safe-bottom`), and anything `fixed`.
  - Window-filling: `h-safe-dvh` / `min-h-safe-svh` / `w-safe-dvw`, never the
    raw `h-dvh` / `min-h-svh` / `w-screen`.
  - Floating over the viewport: the `*-safe-<edge>-gutter` tokens, which are
    the layout's own 1rem or the device inset, whichever is larger.
  - `fixed` overlays are portalled outside `#root` and inset themselves:
    `top-safe-center-y` + `left-safe-center-x` when centred (the horizontal
    centre is displaced by half the DIFFERENCE between the side insets, since
    the landscape housing is only ever on one side), `top-safe-top` when
    full-height, and `max-w-safe-dvw` to cap width. CSS allows one width clamp
    per element, so that cap is a default a call site can displace with an
    unmodified `max-w-*`, not a floor — the contract test is the other half of
    the guarantee. Where a
    primitive already owns `inset-y-0`/`h-full` under a `data-*` variant, use
    `mt-safe-top` + `h-safe-dvh` under that **same** variant —
    `cn()` only displaces a class whose modifiers match, and its
    conflict map lets `inset-y-*` displace `top-*` but not the reverse, so a
    bare `top-safe-top` ties on specificity instead of winning. `sheet.tsx` and
    `drawer.tsx` already do this per side, so their callers need nothing.
  - A full-screen dim is not a surface and stays edge to edge.
  - **The one sanctioned full-bleed surface** is `StandaloneShell`
    (`routes/root-route-components.tsx`) — sign-in and the tour. It is `fixed
    inset-0` and marked `data-full-bleed-surface`, so it takes the viewport
    instead of sitting inside `#root`'s reservation, and its edge-to-edge
    artwork reaches the status bar. The exception covers the BACKGROUND only:
    each surface inside it insets its own content layer, because artwork and
    content are siblings there. `fixed` escapes `#root` wholesale, so a content
    layer must restore **all three** reservations — top and both sides —
    plus the bottom wherever that surface has content near it. Restoring only
    the top reads as handled and still fails in landscape; a band whose
    HEIGHT clears the home indicator does not clear it for a line box centred
    inside that band. Do not add a second full-bleed surface — the contract
    test asserts the marker appears exactly once.
  - New tokens must also be registered in `cn.config.mjs` (package root),
    followed by `bun run cn:build`, or they never conflict with the utility
    they override — which is invisible on desktop, where every inset is zero.
    The build writes the committed `src/lib/cn-tables.ts` that `lib/utils.ts`
    merges against; `src/__tests__/cn-tables-up-to-date.test.ts` fails when the
    config moves without it.
  - When a library takes geometry as a value rather than a style (Radix
    `collisionPadding`), read `readSafeAreaInsets()` from
    `lib/safe-area-insets.ts`. It is the only sanctioned runtime read; do not
    add another `getComputedStyle` call site.
- Prefer composition over editing `src/components/ui/`.
- Spinners: `AgentSpinningDots` only — no new ad-hoc spinners.
- **Never fill with `bg-muted` on a raised surface.** Every preset theme's
  dark variant defines `--muted` identical to `--popover` and `--card`, and
  the flat light presets (github, gruvbox, tokyo-night, nord, everforest)
  collapse it into `--background` too — so a muted fill inside a dialog,
  popover, dropdown, or card is _invisible_, and only the default light/dark
  pair makes it look right. `--accent` never collapses but is too weak to
  substitute (1.05–1.15 in preset darks). Use an alpha of the foreground,
  which is surface-independent by construction: `bg-foreground/8` for a
  solid fill or an interaction state, `/10` for a skeleton, `/6 · /5 · /3`
  descending for tints. `bg-muted` stays fine for zones on `bg-background` /
  `bg-canvas`, and `bg-muted-foreground` (a text color) is unaffected.
  The rule is about the RENDERED fill, not the utility class, so it binds in
  raw CSS too: `var(--muted)` in a `@keyframes` frame or behind a custom
  property collapses identically and no class-level sweep can see it. Watch
  terminal frames especially — an `animation: … both` frame is not a hand-off
  back to the class, it is the element's permanent background from then on.
  `src/__tests__/muted-fill-on-raised-surface-lint.test.ts` guards the `.tsx`
  half and takes a per-line `// muted-fill-ok: <reason>` waiver for a fill a
  collapse cannot erase — the surface does not collapse (`bg-canvas`), or an
  explicit border or a second state channel survives it.
- No `key={x ?? fallback}` when `undefined` already remounts correctly.
- Zustand = client UI state; TanStack Query = server/host data.
- Keep browser-safe unless the task adds a native host.
- **Local browser tiles are CSS-anchored `<webview>` guests.** Overlay
  primitives paint in ordinary DOM stacking above the guest. Importing a
  Radix portal primitive directly outside `src/components/ui/` is still
  banned by the `overlayPortal` ESLint block so portal behavior stays in the
  shadcn wrappers. Toast placement may consult live tile rects; there is no
  native-view occlusion coordinator, snapshot stand-in, or motion freeze.

## Backend calls → TanStack Query

Every host RPC / AuthService / RunnerHost request goes through Query. No
`useState` loading flags or ad-hoc `toast.error` in components.

`epic.index.read` through the task's page session is the exception. The live attachment
combines host revisions, change notices and several windows in one projection.
Components read that projection through hooks.

| Kind     | Use                                                                                                                        |
| -------- | -------------------------------------------------------------------------------------------------------------------------- |
| Host RPC | `useHostQuery` / `useHostMutation` / `useHostQueries` (owns host key + null gate); `useHostInfiniteQuery` for a paged list |
| Non-host | bare `useQuery` / `useMutation` + key from `src/lib/query-keys/`                                                           |

- Return full `UseQueryResult` / `UseMutationResult` — don't narrow.
- Hook names: `use<Namespace><Verb><Noun>` (e.g. `useEpicCreate`).
- Default cache update: `invalidateQueries` in `onSuccess`. Optimistic
  `setQueryData` only when justified.
- Host-swap races: capture `hostId` in `onMutate`, use it in
  `onSuccess`/`onError`.
- Errors: `toastFromHostError` / `toastFromAuthError` / `toastFromRunnerError`
  in `onError` (omit only for inline-error surfaces).
- Pending UX: `disabled={isPending}` + unchanged label + inline
  `AgentSpinningDots`. Never swap labels ("Submitting…"). One exception: a
  retry whose press joins a read already in flight (Settings' offline Try
  again, see `SETTINGS.md`) keeps the spinner, stays enabled and sets
  `aria-busy`. A control that must keep keyboard focus while its own request
  is pending uses `aria-disabled` and a guard in its handler.
- Never inline `["mutation", "..."]` keys — add builders under
  `src/lib/query-keys/`.

Host scope: tab tiles use `useTabHostId()` / `useTabHostClient()`; app-wide
surfaces use `useEffectiveHostId()` / `useHostClient()`. Don't mix.
`useEffectiveHostId()` is the computer that SERVES the app, read from the
selection authority's serving peer (selection model §1) — one decider per app,
delivered to every window — and `null` while Traycer cloud serves
(`useServedByCloud()`) or nothing does yet. It is never a pick that is still
connecting while the cloud or another computer serves. Computer work on such a
surface does not wait for a host: a host query returns `computerNeeded`
(`HostQueryResult`), a task panel's pin carries it, and the surface draws
`ComputerNeededState` in place. Window narration, door covers and readiness
cards read `useDerivedEffectiveHostId()` when they need the computer that is
connecting. The landing draft mirror also uses that ID under an honoured
composer pin so a failover alone cannot make the drafts foreign.

The authority connects automatically, trying this computer first, then
eligible remote computers in stable order, then Traycer Cloud when available.
Only the runtime provider connects the renderer to `runnerHost.selectionAuthority`.
Settings chooses a computer to inspect or configure. The account menu's
**Manage hosts** opens Settings. Other pickers write a per-surface pin
(`useSurfaceHostPin`). A surface with no usable pin resolves its default
before `useEffectiveHostId()`.
Task panels (git diff, file tree, browsers, new terminal) first default to
the sole known host across the task's agents. Zero or
multiple agent hosts fall back to `effective`. This derived default never
writes a pin; composers and already-open tiles keep their separate
placement/binding rules. The Pull Requests panel has no pin and no picker: it
follows the canvas host (`useCanvasHostId`), because every host serves the
same cloud-backed list.
Git Diff's automatic root selection must not latch a host: workspace bindings
can arrive before agent records. Explicit workspace picks still latch.
Palette browser and new-terminal flows read the target task projection and
share their sidebar's surface pin through `useActiveEpicSurfaceHostPin`.

**Surface pins survive outages.** `resolvedHostId` follows the pin while its
host can serve. If the lease is `dead`, the surface follows its usable default
or `effective` until the pin recovers. An expected restart holds the pin.
Deregistration clears it once membership confirms the host has left.
The landing composer and the New bot dialog do not follow anything then: they
stay on the pinned host (`composerHonorsPin`).
Read `honoredSelection`, never `selection`, when resolving a client — the raw
pin still names the dead host. There is no dead-state banner: the chip renders
the RESOLVED host, and the dead host's own picker row says `offline`. On the
website alone, the start page's message box says which of the person's computers
is offline (`awayComputerNotice`), worked out on every render and never stored.
There the window's own "No host is available" card is not drawn over the start
page or a task: the page says it.

Composers have a **target host** (tab host, fork dialog's fixed host, the
new-conversation modal's host). `null` means "this surface owns its
placement", and the two surfaces that own one resolve it differently:

- the **landing composer** resolves its WINDOW-keyed pick ?? the computer held
  by this draft ?? `newBotHost` for a new task (`useComposerPlacement`, at a
  press `readComposerPlacementSnapshot`). A message holds the settled computer.
  A folder or model picked there can hold it as soon as it is holdable, as for
  New bot. Untouched defaults alone follow. The hold stays in the window's
  draft across restarts and outages. Send waits for a fresh press. An explicit
  pick, an emptied draft or lost access releases it. The rule has no last
  used, the serving computer whoever owns it, otherwise only the person's own
  hosts. A draft notes the host the rule gave it (`ruleHostId`), so its
  folders and the desktop's main process follow the same answer. Where drafts
  are MIRRORED does not follow the rule (`useComposerSurfacePick`). The
  exception is a draft opened FOR one machine
  (`LandingDraftTab.namedHostId`, today Settings' "Set up with an agent"),
  whose named host is its override: picker fixed, Send refused while it is
  dead, its own staging surface (`landingDraftSurfaceKey`), the landing
  terminal panel beside it on the same host and surface, and never adopted
  by the mirror, so it stays on the device that named it until it is sent;
- a task's **New bot dialog** and **New bot tab** resolve the draft's own host
  ?? the task's `new-bot` pin ?? the one order for a new bot, `newBotHost`
  (`lib/composer/new-bot-host.ts`): the host the person last started a bot of
  this task on, then a computer that can serve, then an awake sandbox, then
  none, which suggests "New sandbox". The dialog reads it through
  `useEpicConversationPlacement`, the tab through `useNewBotTabHost`, and a
  press through `readNewBotHost`; nothing else may order hosts for a new bot.
  The draft's own host is a person's pick, or the rule's answer HELD once the
  draft has something in it (`placedHost` / `hostChosenBy`). The pin is only a
  host chosen while no draft had taken it: a draft takes it over, and an
  accepted create clears it. In the dialog both stay while their host is down
  (`composerHonorsPin`, as on the landing composer): a sandbox that sleeps is
  staged (`useStageRestingHost`), so Send wakes it, and Send waits for a
  computer. Where the last bot went is read from the task's
  chats, never written as a pin. Every in-Epic trigger (the sidebar `+`, a
  row's "new child", the palette's new-agent items) passes `hostId: null`;
  only a trigger with a machine genuinely in mind (a terminal quote, whose
  terminal exists on one host) names one, and naming freezes the picker (§55).

Only a placement that `effective` answered FOLLOWS a derivation move
(`ComposerPlacement.followsEffective`); one resting on a pin, on the draft's
own host or on another tier of `newBotHost` is not re-pointed by one and does
not narrate one.

**The composer is PLACEMENT.** Its resolved host (the pin rule above, keyed per
WINDOW) decides where a created epic/chat lives for life, so its picker writes
that pin and never the app-wide selection. Submit re-validates: a host the
CALLER NAMED (the row-scoped modal's `overrideHostId`) must not be dead, and —
named, pinned or following — the client the create is about to be sent on must
still address the resolved host, else the composer refuses inline and creates
nothing, never a silent fallback onto whatever the window is bound to. A PIN
whose host is dead is refused the same way (`namedHostDead`): the composer
stays on it and never moves to another host by itself. There is deliberately no separate
reachability gate on the following path: usability of the effective host is the
selection authority's call (selection model §1), and re-deriving it here would
be a second decider.
A create that resolves its host separately from the chip is the bug this
structure exists to prevent; route new composer creates through the placement
the chip is showing.

Every host RPC around a
composer — mentions, slash commands, harness/model catalog, providers/profiles,
pack retry, catalog refresh — and every surface that dispatches into the
focused composer (the palette's Pick provider/model, via
`FocusedComposerEntry.hostClient`) resolves through that host's client
(`…ForClient` hooks / `runTargetHostId` → `useHostClientForHostId`). The
default-host wrappers (`useProvidersList()`, `useGuiHarness*Query()`) are for
app-wide surfaces only (prefetcher, Settings, a palette with no focused
composer) — never inside a composer surface. (`useDefaultHostClient()` was the
third of these and is gone: once `HostRuntimeBinding` carried its own `hostId`
it resolved exactly what `useHostClient()` resolves.)

**"Default host" means the SURFACE's host**, which inside Settings is the
SCOPED one, not the app-wide one. A binding re-provided by a host-scoped panel
names its host (`HostRuntimeBinding.hostId`), and every consumer below it —
`useHostClient()`, `useAddressableHostId()`, the wrappers above — resolves to
that host. Thirteen surfaces re-provide — eleven through `useScopedHostBinding`,
plus the two governed exceptions it lists. Resolve a binding through
`lib/host/binding-host-client.ts` and never inline
`hostClient.createRequesterForHostId(...)` beside a separately-read host id:
that pairing is a defect with its own history, and those resolvers are pure
functions taking the binding as an ARGUMENT precisely so a consumer's own
`useHostBinding()` — including a test's — is what they see.

Persisted "last used" and pending state is per-host too:
`composer-run-settings-store`, `composer-harness-memory-store`,
`workspace-folders-store`, and `worktree-intent-memory-store` bucket by
`hostId` (the toolbar store carries it in `catalog.hostId`; a `null` host
drops the write), and every `WorktreeStagingKey` carries the host its slot
stages for. A new read/write of any of these must pass the composer's target
host — never the flat pre-bucket shape.

A New bot box moved to a host with no last-used settings of its own keeps what
it showed (`useKeptRunSettings`), ahead of the `legacy*` tier and the task's
latest bot, and writes nothing to that host until a pick or a Send.

Anything keyed by a bare **local path** belongs in this set: the same string
names a different directory on two machines, so an unbucketed map silently
merges them. Do not reason that a key is "already host-bound" because its id
happens to imply one host (a chat id, an owner id) — that holds only until
someone adds a slot keyed by an epic or a draft, and nothing checks it. The
migrated memory stores keep their pre-bucket data as a read-only `legacy*`
fallback consulted per key, so a single-host install keeps its memory. That
tier is **transitional**: the first host to act (write or sweep) adopts it
wholesale into its own bucket and retires it, because an unattributed tier
that several hosts read is the same leak in miniature — and one that never
terminates, since a host that supersedes a legacy choice and later has that
entry purged would fall back to the superseded one. Staging slots are pending
picks, so their v1 data is dropped rather than carried.

A host-scoped store also needs its **invalidations** scoped. A worktree sweep
is one machine's filesystem event, so `purgeRemovedWorktreeIntents` (both
stores) takes the swept `hostId` and touches only that host's slots — an
identically-named path or branch on another host still materializes there.
Contrast `clearEpicIntent`, which is account-wide: the epic is gone
everywhere.

`worktreeStagingKeyString` puts the host segment first and percent-encodes it,
so a `:` in a host id can never split the key; an empty segment is the
unresolved-host bucket. Anything that parses a serialized key (the
persistability filter, the purge) counts segments from that layout — add a
segment and both must move with it.

**Deliberate exception — dictation.** `useDictationAvailability` and
`useVoiceDictation` use the computer serving the app, even in a composer
pinned elsewhere. The routing table's `selected-host` route
(`clients/shared/host-client/host-rpc-routing.ts`) enforces the unary half
for every requester. They describe the person at the keyboard, not the run:
`speech.dictate` streams live microphone audio and `speech.ensureModel`
downloads an on-device model, so following a remote run target would ship a
user's audio to a machine they only picked to execute a turn on, and drop a
model download there. The cost is real and accepted — a composer pinned to
host B gates its mic on the app-wide host's model, not B's. Scope a NEW
composer RPC to the target host unless it is about the human's input devices.

## Opening seams (links + tiles)

Two boundaries, both enforced by `eslint/traycer-tile-open-boundary-rules.mjs`
(a `no-restricted-syntax` dimension in `eslint.config.mjs`, so oxlint gets it
through `oxlint-config-adapter.mjs` too):

- **URL egress** — `useOpenLink()(url, kind, event)` (`lib/links/open-link.ts`),
  never a raw `openExternalLink`, `window.open`, or `target="_blank"`. Pick the
  `LinkKind`; it decides in-app vs external.
- **Tile open** — `useEpicTileNavigation().openTile(intent)` (or
  `openTileWithNavigation` outside a component), never a
  `prepare*FocusTarget` action. The intent carries placement, dedupe and source.

Exemptions are per file with a stated reason in `eslint.config.mjs`; the
nested-focus dimension still bans the raw store actions underneath.

## Sandboxed pages and MCP Apps

Wireframes and MCP Apps render in ONE frame component,
`components/sandbox/sandbox-frame.tsx`. Don't frame agent or app HTML any
other way.

- **One frame, one loader.** The frame is `sandbox="allow-scripts
  allow-forms"`, never `allow-same-origin`, on the loader's own origin
  (`lib/sandbox/sandbox-url.ts`: `traycer-sandbox:` on desktop, `/sandbox/`
  elsewhere). The loader (`lib/sandbox/sandbox-loader.ts`, built alone and
  inlined into `sandbox/index.html` as a classic script) waits for the
  resource, then `document.write`s it over itself in the same frame; there is
  no inner frame. That document is the only file the sandbox origin serves,
  and it fetches nothing: WebKit's `*` does not admit iOS's `capacitor:`
  scheme from an opaque frame, so a script or font file there never loads.
  `lib/sandbox/__tests__/sandbox-index.test.ts` holds this.
- **The one frame with `allow-same-origin`.** In a browser tab a worker on a
  separate site serves an artifact's pages (`lib/sandbox/artifact-pages/`),
  and it sees a page's requests only if the page has that site's origin. So an
  artifact page there, and only there, gets `allow-same-origin`, after
  `sandbox-frame.tsx` has checked that the address is this artifact's own on
  the pages site (`isOnArtifactPagesSite`) and not the app's origin, where the
  same rule would hand the page the reader's sign-in. A bridge says it serves
  this way with `workerServing`; the desktop and the phones never do.
- **Policies.** An app's CSP is built deny-by-default from normalized metadata (`lib/sandbox/mcp-csp.ts`);
  its `allow` attribute only from the `SANDBOX_PERMISSIONS` enum. A served
  artifact page's frame delegates `fullscreen` and nothing else
  (`sandboxAllowAttribute`), and the desktop grants it to artifact
  page URLs only, so a `<video>` on the page can go fullscreen. That is the
  browser's own element fullscreen, not the overlay owner's below.
- **Bridge** (`lib/sandbox/bridge-host.ts`). Trust is `event.source ===
  frame.contentWindow`, armed by the nonce. The origin is `"null"` for every
  opaque frame and says nothing; a page on the pages site has a real one, and
  it must match too. In a loader frame any later document disposes the bridge. App methods go to
  `lib/sandbox/mcp-app-bridge.ts`, which reaches the host through the
  `McpAppRpc` seam (`lib/sandbox/mcp-app-rpc.ts`).
- **Links.** Every `ui/open-link` shows `SandboxLinkConfirm` (D42), on every
  client: the frame cannot prove the reader clicked. Never open a frame's link
  without it. The one exception: a link from an artifact page into this Epic's
  artifacts tree opens in an app tile without the confirm. The app cannot prove
  that click either, so the path must never reach anything outside the tree (no
  workspace file, no other Epic, no URL). Every other frame link keeps it.
- **Picture-in-picture.** The bootstrap reports a video entering its
  floating window and, when it plays on after leaving it, the leave; on
  desktop the app then brings its window forward on the tile that holds the
  frame. The page can send that report with no window ever floating, so it
  must never do more than that.
- **Fullscreen** (`lib/sandbox/overlay-owner.ts`). One TOP-LAYER SURFACE per
  window, counting both a fullscreen app and an expanded artifact
  (`components/artifacts/artifact-expansion.tsx`), so the two are mutually
  exclusive. An approval, download or link confirmation, a dialog outside
  the claimant's own surface or composer focus prevents or ends either one.
  A pending interview blocks only MCP Apps so the reader can inspect an
  artifact before answering. An artifact names its own surface with
  `FullscreenClaim.surface` — a popover
  is a `role="dialog"`, so the canvas Pages list would otherwise end the
  expansion it belongs to — and that exempts the surface and nothing else; an
  app's confirms are siblings, so every dialog blocks it.
  The row stays mounted while fullscreen. Either surface is promoted IN PLACE,
  never moved (moving the frame reloads the app or the artifact's page), undoes
  the UA styles of whatever promoted it, insets the safe area itself, claims
  the blocking layer, and leaves on Escape, which is how the phone's back
  button reaches it. The app's surface is a manual popover; the artifact's is a
  native `<dialog>`, always open so the collapsed surface lays out in place and
  raised with `showModal()`, whose inertness is what keeps Tab, a press and a
  screen reader out of the task behind it.
  An Escape pressed inside the app reaches it too: while the host context
  says `fullscreen`, the bootstrap forwards bare Escape on the shortcut
  channel, and the bridge accepts it only from the proven page in that mode.
- **Phones.** An inline app row has a fixed height. A coarse pointer gets
  the "…" sheet (`components/chat/segments/touch-actions-sheet.tsx`) instead of the
  hover bar.
- **Native guards** are a second layer behind the parent `frame-src`, not a
  substitute: desktop `will-frame-navigate` and the scheme handler
  (`desktop/src/electron-main/app/`), iOS `SandboxBridgeGuard.swift` (only
  the main frame on the app origin reaches the Capacitor bridge), Android the
  `@capacitor/android` patch that removes the `addJavascriptInterface`
  fallbacks.
- **Bytes** for captured apps come through `hooks/files/use-artifact-object-text-query.ts`
  by SHA. Inline artifacts use `lib/sandbox/artifact-serving/`. Never read
  captured content through a task file path or host loopback URL.

## Routing

- Auth/redirects → route `beforeLoad`; search → `validateSearch`; critical
  data → route `loader` + Query prefetch. Not component effects.
- Don't mutate UI/stores from preload paths (`beforeLoad`/`loader` may run
  before commit).
- Effects only for external sync (router↔store, streams, browser APIs).

## Testing

Prefer integrated tests (real stores/docs/watchers) over isolated units. Fake
only external/nondeterministic boundaries. Reset stores between tests; use
Testing Library role queries.

A test waits on a fake clock or on an event the code emits, never on real time;
a negative assertion is a fake-clock advance past its budget. A suite that
mounts the real chat list uses `installLegendListTestClock`. A test file over
10 s on its shard runs once more alone, and over 10 s again fails CI unless
`test-budget-allowlist.json` names it with a reason. A time
or size budget too long for that goes in a `*.measure.ts` file, which
`measurements.yml` runs nightly.

Files share a worker (`isolate: false`), and `__tests__/test-file-reset.ts`
resets what one leaves for the next: the module graph and mock registry (so a
store needs no reset of its own for this), timers and frames, listeners on the
window, document, `<html>` and `<body>`, globals, `console`, every constructor
and namespace with its prototype (`URL.createObjectURL`, `Date.now`), immediates,
open `BroadcastChannel`s, the DOM, storage, cookies, selection, URL, and
`hasFocus()`. It also waits for an
import the file left in flight, which would otherwise land in the next file's
graph ahead of its `vi.mock`. A new leak gets a line there and a case in
`test-file-reset.test.ts`. What it cannot reset, a test must
allow for:

- A module Node loads natively (`node_modules`) is evaluated once per worker. A
  library that keeps state at module level goes in `server.deps.inline` in
  `vitest.config.ts`, as `sonner`'s toast queue does.
- `customElements.define` outlives the file, so a fixture creating a defined tag
  may get the real element, shadow root included.
- ProseMirror's `preventScroll` probe is settled once per worker. Every file
  sees "supported" because `test-browser-apis.ts` makes `focus` read its options.

A claim jsdom cannot decide - real layout, painted pixels, real input
dispatch - is a Playwright spec in `browser-tests/` against a fixture page in
`src/__tests__/browser/`; read `browser-tests/README.md` first. Run one file
with `bun run test:browser browser-tests/<file>.spec.ts`; CI runs them all in
`browser-regressions.yml`. Everything else stays in Vitest.

The dev app mounts everything twice (React's strict mode); a release and the
fixture pages do not. Mounted twice, a chat that opens at a saved place far from
its end lands near its top.
Before you report a wrong place, take `<StrictMode>` off in
`desktop/src/renderer-shell/renderer-app.tsx`, uncommitted, and try again.

## Status colors

Four status roles, each a `--<role>` / `--<role>-foreground` pair registered in
`lib/themes/theme-definition.ts` and valued in `builtin-palettes.ts`. Never
reach for a palette hue (`amber-500`, `emerald-600`, `blue-500`) — `bun run
lint` rejects it and names these instead. Color tokens need no `cn()`
registration; that rule is for spacing and size tokens only.

- `warning` — needs attention but nothing is broken: a rate-limit notice, a
  pending approval, a worktree that will be swept.
- `success` — it worked: a completed task, a healthy host, a passing check.
- `info` — worth knowing, no action implied: an update is available, a version
  is newer, a note on a panel.
- `destructive` — it failed or it will destroy something.

The recipe is the same for all four, and it is theme-aware in one class rather
than a light/dark pair: `border-<role>/30 bg-<role>/10
text-<role>-foreground`. The base is the tint (use it at `/5` to `/30`, or
solid for a dot); the foreground is text ON that tint and is verified ≥3:1
against every preset's background, canvas, card and popover.
`text-destructive` is the red-text spelling, and `destructive-foreground` is
for text on a SOLID destructive fill (the unread-count badges).

## Terminal theming (xterm)

Invariants only — read `src/lib/theme-applier.ts`, `terminal-theme.ts`,
`lib/themes/builtin-palettes.ts` before changing:

- `theme-applier.ts` owns `<html>` class / `data-theme` (module-load, outside
  React). Don't write those attributes elsewhere.
- Palette data (including `--term-ansi-*`) lives in `lib/themes/builtin-palettes.ts`; the applier writes the registered CSS tokens. Add presets to that registry, never theme-name CSS selectors.
- `buildTerminalTheme` is sync (no flash); unset bright slots L-shift at runtime.
- Lazy-load `TerminalXtermHost`; clear atlas via `scheduleAtlasClear`.
