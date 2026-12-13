import { describe, expect, it } from "vitest";
import { openSource } from "@/lib/commands/sources/open.source";
import { readSyncItems } from "./source-test-utils";
import type { CommandContext } from "@/lib/commands/types";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";

function noopRouter(): KeybindingRouter {
  return {
    getPathname: () => "/",
    navigateHome: () => undefined,
    navigateSettings: () => undefined,
    navigateToEpic: () => undefined,
    navigateToEpicTab: () => undefined,
    navigateToEpicList: () => undefined,
    navigateSettingsSection: () => undefined,
    navigateToTabIntent: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    isHistoryNavAvailable: () => false,
    canGoBack: () => false,
    canGoForward: () => false,
  };
}

function ctx(targetGroupId: string | null): CommandContext {
  return {
    pathname: "/",
    router: noopRouter(),
    activeTabId: "tab-1",
    activeEpicId: "epic-1",
    focusedComposerKind: null,
    targetGroupId,
  };
}

describe("openSource", () => {
  it("emits nothing for the global palette (no bound target)", () => {
    expect(readSyncItems(openSource.getItems(ctx(null)))).toEqual([]);
  });

  it("emits exactly one Workers category, ahead of the other openers", () => {
    const items = readSyncItems(openSource.getItems(ctx("group-1")));
    // ONE Workers category: Chat and Terminal are interfaces inside it, never
    // peer entity collections. The communication graph trails them as a LEAF -
    // one graph per epic, so a sub-page listing a single row would be a wasted
    // step.
    expect(items.map((item) => item.label)).toEqual([
      "Workers",
      "Terminals",
      "Browser",
      "Mobile simulators",
      "Artifacts",
      "Files",
      "Diff",
      "Text search",
      "Worker office",
    ]);
    for (const item of items) {
      expect(item.group).toBe("open");
    }
  });

  it("keeps legacy chat vocabulary reaching the Workers category", () => {
    const items = readSyncItems(openSource.getItems(ctx("group-1")));
    const agents = items.find((item) => item.label === "Workers");
    expect(agents).toBeDefined();
    for (const legacy of [
      "chat",
      "chats",
      "agent",
      "agents",
      "worker",
      "workers",
    ]) {
      expect(agents?.keywords).toContain(legacy);
    }
  });

  it("every category entry carries a pushable sub-page", () => {
    const items = readSyncItems(openSource.getItems(ctx("group-1")));
    const categories = items.filter((item) =>
      item.id.startsWith("open:category:"),
    );
    // Sub-page item lists are hooks (live records / file trees), exercised in
    // the per-sub-page renderHook tests; here we only assert the wiring.
    for (const item of categories) {
      expect(item.subpage).not.toBeNull();
      expect(item.subpage?.id).toBe(item.id.replace("open:category:", "open:"));
    }
  });

  it("opens the communication graph directly, with no sub-page step", () => {
    const items = readSyncItems(openSource.getItems(ctx("group-1")));
    const commGraph = items.find((item) => item.id === "open:comm-graph");
    expect(commGraph?.label).toBe("Agent office");
    expect(commGraph?.subpage).toBeNull();
    expect(commGraph?.label).toBe("Worker office");
    for (const keyword of ["worker", "workers", "agents", "a2a"]) {
      expect(commGraph?.keywords).toContain(keyword);
    }
  });
});
