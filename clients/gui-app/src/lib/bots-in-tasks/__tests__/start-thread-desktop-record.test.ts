/**
 * A New bot or New thread press reuses a draft tab only after the desktop
 * window is served its composer record: until then a restored tab's typed
 * text reads as empty. The window is a real desktop window whose preferences
 * attach late (`durable-drafts.fixture.ts`).
 */
import "./start-thread-stubs";
import { mockChatDraftStoreCreate } from "./start-thread-stubs";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  launchMain,
  openDraftWindow,
  openDraftWindowLateAttach,
} from "@/lib/persist/__tests__/durable-drafts.fixture";
import {
  BOT_ID,
  OWNER_ID,
  TASK_ID,
  bootOnCurrentGraph,
  chatRow,
  installStartThreadLifecycle,
} from "./start-thread-harness";

installStartThreadLifecycle();

const TYPED: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "typed before the restart" }],
    },
  ],
};

describe("a press before the desktop composer record is served", () => {
  it("opens a fresh draft beside the restored tab whose typed row is not served yet, and leaves that tab and its account as they were", async () => {
    mockChatDraftStoreCreate();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    globalThis.indexedDB = new IDBFactory();
    const main = await launchMain();
    main.setSignedIn(OWNER_ID, `${OWNER_ID}@test.dev`);

    // An earlier run of the window typed into its New bot tab.
    await openDraftWindow(main, "w1");
    const earlier = await bootOnCurrentGraph();
    earlier.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    earlier.createTaskBot();
    const [restored] = await earlier.draftTabsOpen(1);
    const storedBefore = await earlier.storedDraft(restored.ref.id);
    if (storedBefore === undefined) throw new Error("expected a stored draft");
    const address = {
      epicId: storedBefore.epicId,
      chatId: storedBefore.chatId,
    };
    const earlierComposer =
      await import("@/stores/composer/composer-draft-store");
    earlierComposer.useComposerDraftStore
      .getState()
      .setSnapshot(address, TYPED, null);
    await main.flush();

    // The restarted window restores the tab before main serves its composer record.
    const late = await openDraftWindowLateAttach(main, "w2", () => undefined);
    const app = await bootOnCurrentGraph();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    const { openInBotsPaneOnLeft } =
      await import("@/lib/bots-in-tasks/open-task-pane");
    openInBotsPaneOnLeft(TASK_ID, restored.ref);
    expect(app.draftTabs().map((tab) => tab.ref)).toEqual([restored.ref]);
    const composer = await import("@/stores/composer/composer-draft-store");
    expect(composer.pendingComposerDraftRecord()).toBeDefined();
    expect(composer.readComposerDraftSnapshot(address).content).not.toEqual(
      TYPED,
    );

    // The thread press follows the bot press: its tile shows once the bot press has finished.
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    const sentinelOpened = new Promise<void>((resolve) => {
      const unsubscribe = useEpicCanvasStore.subscribe(() => {
        if (!app.draftTabs().some((tab) => tab.pane === "other")) return;
        unsubscribe();
        resolve();
      });
    });
    app.createTaskBot();
    app.startFreshThread();
    await late.attach();
    await sentinelOpened;

    const bots = app.draftTabs().filter((tab) => tab.pane === "bots");
    expect(bots).toHaveLength(2);
    expect(bots.map((tab) => tab.ref)).toContainEqual(restored.ref);
    const fresh = bots.find((tab) => tab.ref.id !== restored.ref.id);
    expect(fresh).toBeDefined();
    expect(fresh?.ref.instanceId).not.toBe(restored.ref.instanceId);
    expect(await app.storedDraft(restored.ref.id)).toEqual(storedBefore);
    expect(composer.readComposerDraftSnapshot(address).content).toEqual(TYPED);
    expect((await app.storedDraft(fresh?.ref.id ?? ""))?.userId).toBe(OWNER_ID);
  });
});
