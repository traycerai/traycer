import { resolve as resolveTestSetup } from "node:path";
import path from "path";
import os from "node:os";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { transformWithOxc } from "vite";
import { compiledReadProblems } from "./vite/compiled-reads";
import { defineConfig } from "vitest/config";
import { vitestRunTemp } from "../../scripts/vitest-run-temp";
import { VitestShardSequencer } from "./scripts/vitest-shard-sequencer.ts";

const availableParallelism =
  typeof os.availableParallelism === "function"
    ? os.availableParallelism()
    : os.cpus().length;
const MAX_TEST_WORKERS = Math.min(
  2,
  Math.max(1, Math.floor(availableParallelism / 2)),
);
// Exercise these render paths with the shipped compiler. Uncompiled tests
// can miss stale results when mutable registry entries, cache pages or clock
// samples change behind a stable identity. Render from subscribed values.
// The compiler can discard an unused tick or memoize a result on inputs the
// timer never changes. A splash, countdown or progress bar can then freeze
// even as its component renders again.
// `simulator-tile` is outside this filter. It records a live session during
// render and a successful simulator.open from the mutation promise. Per-call
// callbacks can be lost when the observer detaches between mount effects.
// Page-chain calculations must see each new cache answer, even when the
// environment and host stay the same.
// `chat-serving-witness`: a hook that memoizes on the witness's stable
// identity instead of the state read from it keeps its first answer, so a
// frame that moves a chat never reaches the compiled hook.
// Include changes to client context, stream state, terminal measurements and
// highlighter readiness or theme even when the object itself is stable.
// Reopening a terminal needs the grid after the measurement wait.
// Some probes also depend on compiled render counts.
// - `chat-accumulated-changes-panel`: an open panel re-rendered every row,
//   and re-sanitised every row's file icon, on every streamed flush, because
//   the tile handed it a new row list per flush. Its rows are skipped on an
//   unchanged list only when it is compiled, so uncompiled the case is red on
//   the fixed tile too.
// - `chat-pinned-stack`: an open todo list re-rendered every row on every
//   streamed flush, because the tile handed the dock a new checklist object
//   per flush. Its rows are skipped on an unchanged checklist only when it is
//   compiled.
// - `use-header-tab-appearance`: it returns a new tab object per call unless
//   compiled, so the strip's memoized tabs only skip a render when it is.
// Sandbox selectors, cooldowns and staged sends must respect changes to
// account, viewer, service, activity, time range, host availability and setup
// even for identical rows.
// Host picks also depend on live configuration and viewer generation.
// Compile deferred-component with deferred-pages. Hoisting a selector out
// of the factory that owns its state can leave that name out of scope.
// - `canvas-artifact-surface`: the compiler keeps the editor's element while
//   the tile above it renders again for its Share button, so no board is drawn
//   again; its case in `object-artifact-tile-canvas-share` counts the renders.
// Artifact answers can change without a new session or artifact id.
// `workspace-file-tile`, `split-slot-chooser`, `resource-monitor-popover`,
// `sidebar-artwork` and `dock-modes` read the same kind of source and are
// correct as they stand; their cases hold that once they run compiled.
// Keep the subscribed render inputs and the guard probe on the same transform.
const REACT_COMPILER_REGRESSION_FILES =
  /[/\\](?:terminal-palette|terminal-theme|terminal-theme-hint|use-pool-tier|secrets-settings-panel|draft-surface-provider|message-bot-button|use-message-bot|draft-new-route-components|bot-connector-settings-read|use-fenced-catalog|canvas-artifact-surface|artifact-version-state|deleted-artifacts-tile|use-epic-file-artifact-version|canvas-comments|canvas-outlines|diff-content-primitive|diff-worker-pool-provider|workspace-file-renderer|composer-prompt-editor|use-traycer-reference-open|use-comment-target-stands|use-workspace-file-list-subscription|shared-stream-subscription|use-header-tabs|use-header-tab-appearance|use-pr-(?:list|detail)-subscription|auth-brand-splash|auth-landing-page|use-auth-splash-cover|relative-time|routing-card|use-environment-members-query|use-git-list-changed-files-subscription|workspace-file-tile|worktrees-enrichment|use-worktree-task-titles|teardown-agent-names|resource-monitor-popover|use-comm-graph-jump|comm-graph-agent-detail-surface|top-level-tab-host|split-slot-chooser|landing-terminal-tile|use-terminal-tile-bootstrap|use-host-terminal-bootstrap|terminal-tile|use-diff-highlight-ready|composer\.source|command-palette|sidebar-artwork|dock-modes|use-host-client-for|use-host-stream-client-for|use-providers-login-ownership|epic-tab-existence-reconciler|chat-routing-menu|tab-appearance-menu|chat-accumulated-changes-panel|chat-pinned-stack|react-compiler-harness-probe|chat-serving-witness|sandbox-tile-state-frame|code-block|use-chat-migration-run|use-sandbox-list-query|use-sandbox-resources-query|use-sandbox-settings-status|pending-sandbox-sends|new-conversation-modal|use-host-scope|deferred-component|deferred-pages|use-artifact-tab-answer|use-index-artifact-content|use-confirmed-artifact-row|use-artifact-pin|use-artifact-card-facts|epic-sidebar|use-artifact-row-delete|use-epic-index-artifact-delete|use-mutation-state-of|indexed-bulk-delete-scope|epic-sidebar-artifact-tree|switcher-row-menu-gate|artifact-index-selection-provider|switcher-artifacts-list|artifact-card-segment|mention-open-button|tab-group-view|use-epic-route-synchronization|use-artifact-rename-delete|switcher-row-actions|use-epic-node-mutations|artifact-row-menu-items|indexed-bulk-export-actions|use-index-artifact-nested-export-offer|use-epic-index-subtree-read|use-index-export-eligibility|use-epic-export-artifacts-mutation|use-index-artifact-export|use-epic-index-question|use-live-artifact-status|use-mention-names-in-text|use-artifact-page-tree|use-artifact-index-viewport|use-artifact-index-reveal|artifact-index-tree-panel|use-paged-sidebar-scroll-anchor|use-scroll-area-window)\.(?:ts|tsx)$/;

// The compiler runs after the JSX transform, and the suite's transform is the
// development one: `jsxDEV(..., this)` passes `this`, the compiler bails on
// every function that returns JSX, and only hooks were ever compiled here - a
// component on the list above ran exactly as uncompiled code, green whether or
// not the bug shipped. The packaged renderer uses the production transform and
// compiles components too, so the listed files get that transform before
// anything else touches them; the rest of the suite keeps development JSX.
// `react-compiler-harness.test.tsx` fails if a listed component stops compiling.
export function compiledAsShipped(files: RegExp[]) {
  const sources = new Map<string, string>();
  return [
    {
      name: "traycer:shipped-jsx-for-compiled-files",
      enforce: "pre" as const,
      async transform(code: string, id: string) {
        const file = id.split("?")[0];
        if (!files.some((pattern) => pattern.test(file))) return null;
        if (file === id) sources.set(id, code);
        if (!file.endsWith(".tsx")) return null;
        const result = await transformWithOxc(code, file, {
          jsx: { runtime: "automatic", development: false },
        });
        return { code: result.code, map: result.map };
      },
    },
    babel({ include: files, presets: [reactCompilerPreset()] }).then(
      (plugin) => ({ ...plugin, enforce: "post" as const }),
    ),
    {
      name: "traycer:compiled-reads",
      enforce: "post" as const,
      transform(code: string, id: string) {
        if (!files.some((pattern) => pattern.test(id))) return null;
        const source = sources.get(id) ?? "";
        sources.delete(id);
        const problems = compiledReadProblems(id, code, source);
        if (id.endsWith("/react-compiler-harness-probe.tsx")) {
          if (
            problems.length !== 2 ||
            !problems.includes("StaleHostProbe: discarded useProbeVersion") ||
            !problems.includes("StaleHostProbe: cached active host")
          ) {
            throw new Error("The compiler guard missed its stale render probe");
          }
          return null;
        }
        if (problems.length) {
          throw new Error(
            `Pass the subscribed value into the render calculation in ${id}: ${problems.join(", ")}`,
          );
        }
        return null;
      },
    },
  ];
}

export default defineConfig({
  root: import.meta.dirname,
  // Run the affected composer boundary through the packaged desktop
  // renderer's compiler preset. The regression that motivated it was
  // invisible when tests skipped this pass because the compiler may replace a
  // React imperative-handle facade during an ordinary editor render. The filter
  // keeps unrelated GUI tests on their existing fast transform path.
  plugins: [
    vitestRunTemp(),
    ...compiledAsShipped([
      /[/\\]use-registered-host-environment-statuses\.ts$/,
      REACT_COMPILER_REGRESSION_FILES,
      /[/\\](?:use-identity-generation|use-cloud-provider-api-key-query|use-account-profile-set-enabled|use-pool-drafts|use-draft-place-peer)\.ts$/,
      /[/\\](?:team-viewing-host-picker|use-surface-host-pin|use-composer-surface-host-pin|use-new-bot-host-pin)\.tsx?$/,
      /[/\\](?:move-progress-dialog|use-overview-inventory|host-overview-settings-card|use-environment-host-read-query)\.tsx?$/,
      /[/\\](?:use-mention-items|new-bot-window|use-cached-providers-list|sweep-host-list|use-requester-host-id)\.(?:ts|tsx)$/,
    ]),
    react(),
    // Browser fixtures start Vite with
    // `--config vitest.config.ts`. Without this plugin, `@import "tailwindcss"`
    // in src/index.css has no PostCSS fallback to build the utility rules.
    // Unstyled blocks can pass alignment and colour checks by accident.
    //
    // jsdom runs are unaffected: vitest does not process CSS by default, so
    // this changes what the dev server serves, not what the suite transforms.
    tailwindcss(),
  ],
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(__dirname, "src") },
      {
        find: "@traycer-clients/shared",
        replacement: path.resolve(__dirname, "..", "shared"),
      },
      {
        find: /^@traycer\/protocol\/utils\/(.*)$/,
        replacement: path.resolve(
          __dirname,
          "..",
          "..",
          "protocol",
          "utils",
          "$1",
        ),
      },
      {
        find: /^@traycer\/protocol\/(.*)$/,
        replacement: path.resolve(
          __dirname,
          "..",
          "..",
          "protocol",
          "src",
          "$1",
        ),
      },
      {
        find: /^@traycer\/html-source$/,
        replacement: path.resolve(
          __dirname,
          "..",
          "..",
          "packages",
          "html-source",
          "src",
          "index.ts",
        ),
      },
    ],
  },
  test: {
    // Vitest 5 flipped clearMocks to true; keep the v4 behavior (mock call history persists across tests).
    clearMocks: false,
    // Anchored to the package directory so siblings whose names merely
    // CONTAIN "zod" (`zod-to-json-schema`, `@hookform/resolvers/zod`) are
    // not dragged in. Full rationale for the workaround itself lives in
    // `clients/desktop/vitest.shared.ts`.
    //
    // `sonner` is inlined for what it keeps: its toast queue is module state, and
    // with `isolate: false` a module Node loaded natively is shared by every file
    // a worker runs, so one file's toasts would render in the next file's Toaster.
    // `fake-indexeddb` is inlined for the same reason: `fake-indexeddb/auto`
    // installs `indexedDB` when it is first evaluated, so a file that imports it
    // after another file in the worker got a cached module and no `indexedDB`.
    // `@vitest/web-worker` installs `Worker` the same way.
    // `@legendapp/list` builds one ResizeObserver for its module's lifetime, so
    // a later file's stubbed observer would never hear from the list.
    // The worker reset cancels pending animation frames. Motion's frame batcher
    // must reset with them, since it keeps a latch for an already scheduled frame.
    // It cancels pending timers too, and both editors keep one for the whole
    // module: Tiptap's carets wait for one shared timeout, and the code editor
    // counts the pause after typing on one shared interval. A file that ended
    // with one pending left the next files without carets or outside changes.
    // The collaboration extensions go with `y-tiptap`, whose plugin keys they
    // share with the app.
    server: {
      deps: {
        inline: [
          /[\\/]node_modules[\\/]zod[\\/]/,
          /[\\/]node_modules[\\/]sonner[\\/]/,
          /[\\/]node_modules[\\/]@legendapp[\\/]list[\\/]/,
          /[\\/]node_modules[\\/]fake-indexeddb[\\/]/,
          /[\\/]node_modules[\\/]@vitest[\\/]web-worker[\\/]/,
          /[\\/]node_modules[\\/](?:motion|framer-motion|motion-dom|motion-utils)[\\/]/,
          /[\\/]node_modules[\\/]@tiptap[\\/](?:y-tiptap|extension-collaboration|extension-collaboration-caret)[\\/]/,
          /[\\/]node_modules[\\/]@uiw[\\/]react-codemirror[\\/]/,
        ],
      },
    },
    environment: "jsdom",
    setupFiles: [
      resolveTestSetup(
        import.meta.dirname,
        "../../scripts/test-worker-environment.ts",
      ),
      resolveTestSetup(
        import.meta.dirname,
        "../../scripts/test-poll-lasts-its-test.ts",
      ),
      "./__tests__/test-file-reset.ts",
      "./__tests__/test-browser-apis.ts",
      "./__tests__/test-element-wait.ts",
    ],
    sequence: {
      setupFiles: "list",
      sequencer: VitestShardSequencer,
    },
    include: [
      "__tests__/**/*.test.ts",
      "__tests__/**/*.test.tsx",
      "src/**/__tests__/**/*.test.ts",
      "src/**/__tests__/**/*.test.tsx",
    ],
    globals: false,
    pool: "forks",
    isolate: false,
    // A few suites advance large fake-timer windows. Limiting concurrently
    // running files keeps those timers responsive on CI's shared runners.
    maxWorkers: MAX_TEST_WORKERS,
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // Don't let a stray post-teardown async error (a timer/socket/microtask
    // rejecting after a test finished) fail the whole run with exit 1 and no
    // failing test - the classic intermittent CI flake. The setup file
    // (`__tests__/test-browser-apis.ts`) still logs every such error, so we keep
    // visibility instead of silently swallowing it.
    dangerouslyIgnoreUnhandledErrors: true,
  },
});
