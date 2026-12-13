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

The publish-time flip is wired into the pack. npm does not apply
`publishConfig.exports` on pack, so `prepack` runs `bun run build` and then
`scripts/pack-manifest.cjs apply`, which copies `publishConfig.exports` and
`publishConfig.types` to the top level of the manifest the tarball carries;
`postpack` runs `restore` and puts the repository manifest back byte for byte
(a pack that died in between is repaired by the next `apply`). There is no
publish workflow: a release is `npm pack` in this folder followed by
`npm publish` of the tarball it wrote, so the registry sees the manifest that is
inside the tarball. `__tests__/packed-exports-resolve.test.ts` packs the
package into a temporary folder and imports every exported subpath from a
consumer outside the workspace, so a subpath missing from `files` or `exports`
fails it. A source export with no `publishConfig.exports` twin is not shipped;
only the test helper `./host-transport/__tests__/chunk-reassembler-conformance`
is meant to be one of those. The `catalog:` dependency specifiers still need
resolving to concrete versions before a publish.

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
