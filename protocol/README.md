# @traycer/protocol

The single shared contract between Traycer clients (desktop · cli · gui-app) and
the host. Every consumer lives in this monorepo today and resolves the contract
straight from TypeScript source.

For provider authentication evidence, status versions, Send gating and
recovery, see [Provider authentication evidence](provider-auth.md).

## Build & consumption

- **In-repo resolution is source-first.** `exports` point at the TypeScript
  source (`./src/*.ts`, `./utils/*.ts`), so the whole monorepo — host,
  clients, the CLI esbuild bundle, and every vitest suite — resolves protocol
  with **no build step**. This is the intentional pre-split state: a fresh
  checkout type-checks, tests, and bundles without first compiling protocol.
- `bun run build` compiles `src/` + `utils/` to `dist/` (JS + `.d.ts`) via
  `tsconfig.build.json`, then runs `scripts/patch-dist-esm-imports.cjs` to add
  `.js` extensions to the emitted relative `import` specifiers so the compiled
  `dist/` is loadable by raw Node ESM (not just bundlers). This is **publish-only
  output**: nothing in-repo consumes `dist/`, and `dist/` is gitignored.

### Publishing ships `dist/` via `publishConfig` — never flip the top-level `exports`

The top-level `exports`/`types` MUST stay pointed at `./src/*.ts`. `dist/` is not
built in CI (`bun install --frozen-lockfile` + pre-commit run no build), so a
`dist`-pointing top-level `exports` map makes every in-repo Node/vitest/tsc
consumer fail (`ERR_MODULE_NOT_FOUND` / `TS2307`, e.g. `packages/common`
importing `@traycer/protocol/...`). This has regressed CI twice — do not do it.

The publish-time flip is already wired and automatic: **`publishConfig.exports`
(and `publishConfig.types`) point at the compiled `./dist/...` outputs.** npm
applies `publishConfig` to the manifest at publish time, so `npm publish`
(see `release-npm-protocol.yml`, which runs `bun run build` first) ships a
`dist`-pointing package while the in-repo `exports` stay on source. No manual
edit is needed at the repo split — the only remaining split-time chore is
resolving the `catalog:` dev specifiers to concrete versions.

The compiled `dist/` is raw-Node-ESM-loadable because `patch-dist-esm-imports.cjs`
rewrites `tsconfig.build.json`'s extensionless relative specifiers (e.g.
`import "./framework/index"`) to extensioned ones (`"./framework/index.js"`). So
the published package works for both bundler consumers (host via esbuild, OSS
clients via Vite/esbuild) and any future unbundled raw-Node-ESM consumer.

## Test time

A test file over 10 s on the merge run fails the `test (@traycer/protocol)` leg
unless `test-budget-allowlist.json` names it with a reason
(`scripts/test-budget.ts`).

- A wait is a fake-clock advance or an awaited event, never real time.
- A fuzz or parity sweep is sized by case count. The push run takes enough cases
  to catch a regression, and `HOST_MEASUREMENT_FULL=1` runs the rest in the
  nightly `measurements.yml`.
- A whole host registry is validated once, in
  `scripts/compat/__tests__/static-registries.test.ts`. A test validates the lines
  it claims, as `{ [method]: hostRpcRegistry[method] }`; the tripwire beside that
  file fails on a new whole-registry call, or one made through a name or copy in
  the same file.

## Three version systems — keep them separate

This package participates in **three independent versioning schemes**. They are not
the same number and must not be conflated:

| System                                               | Where                                                         | Granularity          | Purpose                                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------- | -------------------- | --------------------------------------------------------------------------------- |
| **npm semver**                                       | `package.json` `version`                                      | whole package        | Distribution. Which build of the contract a client/host depends on.               |
| **per-method `{ major, minor }` RPC schema version** | `src/framework/versioned-rpc.ts` (the versioned-RPC registry) | per RPC method       | Handshake contract. What the client↔host handshake negotiates against at runtime. |
| **persistence `{ major, minor }` schema version**    | `src/persistence/registry.ts`                                 | per persisted record | Compatibility of on-disk and Yjs record shapes across readers and writers.        |

The runtime handshake negotiates compatibility using the **per-method
`{ major, minor }`** schema versions in the versioned-RPC registry — never the
npm semver of the package. A patch bump to the npm version does not imply a
schema change, and a schema change is gated by the registry's additivity rules
independently of how the package is versioned for distribution.

Persistence versions are negotiated and evolved separately from RPC versions.
See [`src/persistence/COMPATIBILITY.md`](src/persistence/COMPATIBILITY.md) for
the same-major rules, breaking-change policy, and frozen epic-schema review
workflow.

## Optional archived-bot previews

`epic.previewArchivedBots@1.0` is an unpolled read for an addressed peer
that advertises it. A first request names the canonical task, replica mode
and previous view, or `null` for bootstrap. A continuation carries the same
scope, the current view, and its opaque cursor.

The serving peer resolves visibility, ownership, winning rows and settled
roles before selecting the archived bots. A bot must have a title or at least
one eligible archived thread. A pending move cannot qualify. The exact parent's
archived thread count uses the same settled, visible thread membership as
`epic.previewArchivedThreads`, including untitled threads and excluding
workers. Zero is a certified count. Each row carries the chat, owner and origin
IDs, title, archive and update times, appearance when available, and count.
Opening, restoring and routing use their existing reads.

A page returns up to three roots in descending order by
`archivedAt ?? updatedAt`, breaking ties by ascending JavaScript string chat
ID. Every page, including empty and terminal first pages, carries a view
receipt. A next cursor indicates a further root on that cut and binds the exact
view and exclusive last rank. The producer authenticates both tokens for this method and
binds them to the admitted viewer, serving authority, canonical task, replica
mode and source lifetime. Recheck access and the cut at delivery. A stable
continuation preserves the view and starts strictly after the accepted boundary.
A stable view certifies the entire ordered result, including retained suffixes
and EOF. A stable first read returns the same first page and next cursor. The
caller compares them to the accepted first page. Bootstrap with a null view
once that evidence is retired. A distinct token alone cannot prove rank
progress.

A reset carries a new first page and view. An expired continuation carries
only the scope and request echoes. Clear any retained root prefix and dependent
thread prefixes before publishing either outcome. Unavailable answers provide
only their reason and echoes, with no new view or EOF evidence. The root view
loses continuity on a root addition, removal, rank move, display change or
winner replacement anywhere in the ordered result, including replacement at
the same owner and origin. It also loses continuity when eligible child
membership or preview metadata changes even at the same count. Reset the
first read or expire the continuation, even when the first page remains
identical. Use the same transition if the serving peer loses the old scope or
cannot account for its changes. Preserve genuine access refusals.

Call `previewArchivedBotsAnswerForRequest` at publication with the accepted
first page, current cursor, last accepted row (`lastRow`), set of accepted
winner IDs (`heldChatIds`), current task and replica mode. Update the boundary
and add IDs to that same set when appending a page. Clear both with the prefix.
Capture a local generation at dispatch. Invalidation, resume and authority changes retire old roots and
dependent threads and fence in-flight replies. A thread reset or invalidation
of a retained archived parent also retires that root view. The two methods
have independent tokens. A root count and a later thread page can describe
different cuts if a change intervenes.

IDs and titles are bounded by UTF-8 bytes, tokens use the base64url alphabet,
and the strict response schema caps the encoded body at 128 KiB. The serving
adapter checks the full response envelope. An incomplete or oversized page
fails without advancing its cursor.

## Optional archived-thread previews

`epic.previewArchivedThreads@1.0` stays off the released floor. A caller uses it
only on an addressed peer that advertises it. The existing record reads and
their negotiated versions are independent of preview browsing.

A first request names the canonical task ID, a replica mode, up to eight
distinct exact bot parents and the previous view token, or `null` for bootstrap. A continuation
names one parent and supplies both the current view and its cursor. The producer
rechecks the viewer, the serving authority and the winning parent. Active and
archived bot parents may qualify. It resolves visibility, winner and role before
filtering or limiting. An archived thread must match the parent's chat ID via
`threadOf`, match its owner and origin, and have no pending move. The viewer and
serving host come from the admitted request and endpoint. The active-thread
Mine filter leaves the archive population intact.

Every successful batch returns a view token, including empty and terminal
pages. The producer authenticates opaque tokens for this method and binds the
view to the viewer, admitted visibility, task, replica mode, ordering and
serving authority lifetime. The cursor also binds the exact parent, group
generation and exclusive last `(createdAt, chatId)` rank. Page order is
millisecond creation time descending and JavaScript string ID ascending. A
continuing page carries three display rows. A terminal page can be shorter.
Opening a chat, routing its transcript,
mutating it and ingesting a held record use their existing independent reads.

Apply the response transition before installing any page in the same
publication. A delta accounts for every affected parent in the prior view and
current request scope, including both sides of a move and parents that became
empty. Different exact versions of a parent ID can be requested together. At
most one is certified by a page. Accepting a new winner requires withdrawing the
previously certified exact parent or resetting the view. The producer sends a
reset when completeness or scope cannot be
certified, including after lost history, overflow or replacement. Reset and
invalidation of a continuation's own parent expire it. A stable sibling
continuation can still serve. On resume or invalidation, revalidate against the
prior view even for an empty or terminal group. A continuation is sent only on
an explicit action.

The transport checks the envelope and can pass the result through on the
negotiated version. The preview consumer calls
`previewArchivedThreadsAnswerForRequest` before publication. It parses the
method's strict schema and checks the ordered exact parent and cursor echoes,
task and replica mode, current authority, view and local publication generation.
Advance the generation on a task or authority change. Use the exact parents of
all still-retained certified groups, including empty and terminal pages, for
withdrawal checks. Before publishing, verify the group's current request and
cursor, and check the suffix against its prefix and other retained groups. Opaque
tokens carry serving evidence, and the producer establishes a coherent winner
cut across parents. Unavailable replies carry only a reason and request echoes.
An incomplete group preserves the distinction between a failed read and a
certified empty page.

IDs and titles are bounded by UTF-8 bytes. Cursor and view tokens use only the
base64url alphabet. The schema bounds invalidations and the encoded reply
body, reserving headroom inside the 1 MiB pool budget for framing. The serving
adapter checks the actual encoded envelope. A winning row outside the domain,
or a result that cannot fit including JSON escaping, requires an explicit
non-success. Preserve the full page or fail it without advancing its cursor.

## Opening a new minor on a stream — the pins a local run does not reach

Freezing the old line and registering the new one is the visible half. These
are the places that know the old number; the protocol's own compile and tests
touch none of them, and CI finds each one separately.

1. `src/framework/__tests__/versioned-stream-rpc.test.ts` restates
   `latestMinor` for every stream, on purpose. Move the literal.
2. `clients/shared/host-transport/*-stream-client.ts` may parse with an explicit
   `...ServerFrameSchemaV<N>`. A stale `N` does not fail: it silently strips the
   new key. The subscribe floor negotiates the latest minor, so tests beside it
   that assert a literal minor break too.
3. `clients/traycer-cli/src/internal/__tests__/host-rpc.test.ts` asserts by
   identity against the registry's latest `serverFrameSchema`.

Grep the tree for `ServerFrameSchemaV<old>` and `latestMinor).toBe(`, and run
those three suites before calling the bump done.

One trap is on the other side of the wire. A floor that means "the minor where
feature X arrived" must be a literal. Written as `registry.latestMinor` it is
right on the day it is written and wrong the day the next minor opens: it slides
up with the ceiling and refuses every peer still on the line that introduced X.
