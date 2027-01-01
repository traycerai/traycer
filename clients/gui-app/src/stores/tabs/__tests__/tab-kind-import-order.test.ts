import { beforeEach, describe, expect, it, vi } from "vitest";

// Import each kind first in a fresh graph. A cycle back to the registry
// can build TAB_KINDS before that kind is initialized (undefined here,
// a temporal dead zone in the browser). Registry-first imports can hide it.
// vite-node can miss the indirect chat-dock-panel-row entry, so the
// composer-queue-dock.tsx browser fixture covers that path.
const FIRST_IMPORTS: ReadonlyArray<readonly [string, () => Promise<unknown>]> =
  [
    [
      "kinds/sample-workspace",
      () => import("@/stores/tabs/kinds/sample-workspace"),
    ],
    ["kinds/epic", () => import("@/stores/tabs/kinds/epic")],
    ["kinds/draft", () => import("@/stores/tabs/kinds/draft")],
    ["kinds/history", () => import("@/stores/tabs/kinds/history")],
    ["kinds/settings", () => import("@/stores/tabs/kinds/settings")],
  ];

describe("tab registry import order", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it.each(FIRST_IMPORTS)(
    "builds every kind when %s is imported first",
    async (_name, importFirst) => {
      await importFirst();
      const { TAB_KINDS } = await import("@/stores/tabs/registry");
      for (const [kind, module] of Object.entries(TAB_KINDS)) {
        expect(module, kind).toBeDefined();
        expect(module.kind).toBe(kind);
      }
    },
  );
});
