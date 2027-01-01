# AGENTS.md

Default branch: `main`. Bun 1.5.0 workspaces + Nx.

Open-source **clients, CLI, and protocol**. The Traycer Host and cloud backends
are **not** here — the CLI provisions a signed host from GitHub Releases; see
[`clients/traycer-cli/README.md`](clients/traycer-cli/README.md). Setup,
toolchain and pre-commit hooks: [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Nested docs (read when editing there)

- [`.github/AGENTS.md`](.github/AGENTS.md) — the pull-request CI gate and the
  merge run. Read it before editing a workflow or a CI script
  (`scripts/ci-*`, `scripts/__tests__/ci-pull-request-gate.test.mjs`)
- [`clients/gui-app/AGENTS.md`](clients/gui-app/AGENTS.md)
- [`clients/desktop/AGENTS.md`](clients/desktop/AGENTS.md)
- [`clients/mobile/AGENTS.md`](clients/mobile/AGENTS.md)
- [`mintlify/AGENTS.md`](mintlify/AGENTS.md) — public docs site
  (docs.traycer.ai); every page there is published

## Map

| Path                   | Package                        | Role                             |
| ---------------------- | ------------------------------ | -------------------------------- |
| `protocol/`            | `@traycer/protocol`            | Client⇄host wire contract        |
| `clients/traycer-cli/` | `@traycer-clients/traycer-cli` | CLI (host install, auth, agents) |
| `clients/shared/`      | `@traycer-clients/shared`      | Transport / auth / formatting    |
| `clients/gui-app/`     | `@traycer-clients/gui-app`     | GUI renderer                     |
| `clients/desktop/`     | `@traycer-clients/desktop`     | Electron shell                   |
| `mintlify/`            | —                              | Public docs site (Mintlify)      |

## Commands

```bash
bun install
bun scripts/lint-changed-files.mjs origin/main  # lint the files your branch changed
bunx nx run @traycer-clients/traycer-cli:build   # single package; only when changing packaging

make dev-desktop                # signed host from Releases + HMR desktop
make dev-desktop VERSION=1.2.3  # pin host release
```

`make dev-desktop` talks to the **production** cloud — no local backends.

## Local checks: narrow, never full

**Never run a full compile, lint, format, test or build by hand:**
`bun run compile`, `lint`, `format`, `test` or `build`, `make test-affected`,
a project's whole `lint`, or `pre-commit run --all-files`. gui-app's lint
needs about 9 GB and its type-check about 5 GB; two at once have stalled a
24 GB Mac. The commit hook and CI run them.

While you work, check only what you touched:

- Lint the changed files: `bun scripts/lint-changed-files.mjs origin/main`,
  or `bun run lint:files <paths>` inside a project. If the first prints
  `linting every affected project` or `$ bun run lint`, stop it and use
  `lint:files`.
- One test file: `bunx vitest run <path>` from its project.
- One package's `compile`, only to diagnose its failure. Never run `tsc`.

**Commits** need DCO (`git commit -s`) and nothing run by hand first. The
hook lints the changed files, formats the staged ones, and type-checks the
affected projects, inside one machine-wide slot. Tests and builds run in CI.
nx runs without its daemon (`useDaemonProcess: false`): leave it off.

## When CI runs

A team pull request into `main`, an `integration/*` branch or a `land/*`
branch runs **no CI, on purpose**, except the CodeQL scan: every required
check reports passed, so a merge needs review only, and the commit hook is the
only other automatic check before merge. Work on those branches is tested by
the merge run once it reaches `main`. Pull requests from forks and bots, and
into any other branch, run every check; watch them with
`gh pr checks --watch` and fix what they report.

**Never manually trigger a CI test or check workflow, replay a CI shard, or
rerun CI.** Use the narrow local checks above and watch the automatic runs on
the merge to `main` and on pull requests where CI runs. Follow the existing
rules for deploy and release workflows.

**Every push to `main` starts a run of every workflow, and each runs what the
push reaches.** `pre-commit.yml` narrows with `nx affected`;
`protocol-compat.yml`, `real-supervisor.yml` and `gradle-wrapper.yml` have a
`changes` job that calls `scripts/ci-push-scope.sh`, which holds their
relevance lists; `browser-regressions.yml` and `formal-regressions.yml` carry
their own. `codeql.yml`, `secret-scan.yml` and `scorecard.yml` scan the whole
tree on every push: a secret or a vulnerable pattern can land in any file.

Four rules keep that selection a gate rather than a hole:

1. A change to a workflow file runs that workflow in full.
2. A change to the root `package.json`, the lockfile, `nx.json` or a root
   tsconfig runs everything.
3. A failure of change detection runs everything, and never skips.
4. A push that skips a suite inherits the last green result for it, which is
   correct only because the range starts at the last push **that workflow**
   passed on (`scripts/ci-last-green-sha.sh`), not at the push before it.

No workflow filters its own push trigger by path. Narrowing is always a
job-level skip inside a run that happened, because the internal repository's
release gate refuses a commit whose own push started no run.

No test may need a retry: a test passes on its first attempt (owner ruling,
3 Nov 2026). `trunk-red.yml` re-runs nothing, so a failed `trunk-red` run means
a merge run failed on attempt 1 and `main` is red, to be fixed forward. A red
merge stays red until a run covering it passes, and a red `main` blocks the
internal repository's staging train and promotion.

How the gate works and how a new workflow carries it:
[`.github/AGENTS.md`](.github/AGENTS.md).

## Pull request descriptions

A pull request is checked again at release, by using the app, and that check
reads the description to learn what the change was meant to do. Fill the
template's `## Decisions` section when the change holds a choice a reader
would otherwise have to guess: what you chose, why, and what you considered
and left out. Delete the section for a small fix.

## Non-negotiable

**Protocol** — `@traycer/protocol` uses per-method `{ major, minor }` RPC versions
negotiated at handshake (not npm semver). CLI **inlines** protocol at build time.
See `protocol/README.md`.

**Host identity** (GUI):

1. `hostId` is canonical; "device" is UI copy — no parallel `deviceId` field.
2. A tile reads its host from `<TabHostProvider>` → `useTabHostId()`, resolved
   once in `renderTile`. Never use `useAddressableHostId()` inside a tab.
   Chat, terminal and machine-content tiles (workspace files, diffs, browsers,
   pull requests) keep the host stamped at open for life. Check reachability
   at tab-open only. Clone a terminal or machine-content tile to change hosts.
   Continue Here (`chat.continueHere`) keeps the chat ID. The app can navigate
   to the returned host while a Give is pending. Only a server-authorized Give
   or Take moves authority. Reuse the matching destination tile if present,
   otherwise open a new one. Never retarget an existing tile.
   A task move is an exception: a moved chat keeps its id, gets a new owner
   and computer, and the app swaps its open tabs to that computer.
   Task-record tiles (artifacts and Deleted artifacts) follow the server that
   holds the task, a computer or Traycer cloud.

**No rollout switches** — a feature merges finished and on. Never add an
environment variable, build flag or code constant that hides a feature or keeps
a way to turn it off, and never offer "land it switched off" as an option.
Unfinished work stays on its integration branch. What a host or server can't do
yet is read from its negotiated protocol version or its answer, never from a
flag in the client. A person's own preference is not a switch. Do not copy an
existing switch: they are being removed.

**Shared code** — transport/auth in `clients/shared/`; wire contract in
`protocol/`. Don't duplicate. One exception: the remote session core
(`RemoteSession`, the relay socket, streams, the scheduler, Noise and mux
chunking) lives in `protocol/src/host-transport/remote/`, because a host
dialing another host drives it too. Put a change in `protocol/` if both peers
need it, in `clients/shared/` if only the desktop does.

**User-facing copy** — a setting description, label, tooltip, toast, error
message or docs row says what the thing does and what it costs the person, and
nothing else. Leave out how it is built: the model or library behind a
feature, its licence or version, per-engine language lists, the mechanism.
Test every sentence: does the reader need it to decide or to act? Keep to the
length of the neighbouring rows. When a reviewer calls copy inaccurate or
incomplete, cut the claim before adding words; never enumerate to make a broad
sentence true. A change that gives the person nothing new to configure changes
no copy. Licence and attribution text goes in a notices file, not in the
interface.

## Type safety (ESLint — do not bypass)

```ts
// BAD                         // GOOD
fn(x?: T)                      fn(x: T | undefined)
fn(x = 1)                      fn(x: number)  // caller passes explicitly
...args: [T?] | []             // no rest-tuple optionals
as any / as unknown / chained  // narrow or define a real type
ReturnType<typeof fn>          // name the concrete type
```

## Slop the sweep keeps finding

| BAD                                                             | GOOD                                                                                  |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Repeat the same input, path and assertion in another test.      | Keep one case; add coverage only for a distinct regression.                           |
| Let a test inherit mutable fixture state from another test.     | Reset shared fixture state for every test and restore temporary overrides in cleanup. |
| Leave A's contract above newly inserted B.                      | Keep each contract comment attached to the declaration or operation it describes.     |
| Assert only a constant or two aliases.                          | Assert its effect through the real consumer.                                          |
| Let a fixture bypass the mechanism its test names.              | Reach the intended mechanism and make its effect determine the result.                |
| Ticket BEGIN/END or review-round markers in source.             | Remove workflow markers; retain durable invariants.                                   |
| Carry state that no consumer reads.                             | Remove unused fields and the work that populates them.                                |
| Wrap one call or expression without a distinct contract.        | Keep the expression at its caller.                                                    |
| Describe access using a retired owner or cache policy.          | Match the current authorization boundary and freshness policy.                        |
| Export a module-only implementation with no external consumer.  | Keep it private; retain public and registered contracts.                              |
| Require port members that no consumer reads or calls.           | Keep only the members consumers use; remove fixture no-ops.                           |
| Repeat an assertion implied by an exact result check.           | Keep the exact check and assertions for distinct effects.                             |
| Repeat identical bodies in cases of the same switch.            | Group the case labels above one shared body.                                          |
| Assert only that a required field exists.                       | Exercise its effect through the real consumer.                                        |
| Keep comments or test titles that describe a retired contract.  | Update or remove stale claims when the contract changes.                              |
| Assert only a test double's implementation.                     | Assert production behavior through the real consumer.                                 |
| Treat a sleep or fixed microtask count as operation completion. | Await the operation's completion or its observable outcome before asserting.          |
| Keep runtime declarations with no production consumer.          | Remove unused declarations and tests that exercise only them.                         |
| Check for a result the private implementation cannot return.    | Make its return type exact and remove the unreachable branch.                         |
| Cast a partial fixture to a constructible browser type.         | Use the real constructor to create the fixture.                                       |
| Write a comment that restates the code or comment beside it.    | Remove it; comment only a reason or invariant the code cannot show.                   |
| Copy a fixture another test file already builds.                | Import or spread the shared fixture; override only the fields that differ.            |
| Reassign a fixture to the value its setup already gave it.      | Keep the shared setup; override only what the test changes.                           |
| Narrate in a comment how the code or its review got here.       | State the current invariant; history belongs in the commit.                           |
