/**
 * The computer a New bot draft opens on, and that a thread's draft stays on its
 * bot's whatever was picked for the task's new bots.
 */
import "./start-thread-stubs";
import { describe, expect, it } from "vitest";
import { untilClockless } from "@/__tests__/until-clockless";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostFleetEntry } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  listedComputerEntry,
  stoppedSandboxEntry,
} from "@/lib/host/test-support/listed-computer-entries";
import {
  BOT_ID,
  OTHER_HOST_ID,
  OWNER_ID,
  TASK_ID,
  boot,
  chatRow,
  installStartThreadLifecycle,
  type App,
} from "./start-thread-harness";

installStartThreadLifecycle();

/** A computer the account no longer lists. */
const DEPARTED_HOST_ID = "departed-host";

/** Picks `hostId` as the computer for this task's new conversations. */
async function pickForTask(hostId: string): Promise<void> {
  const { newConversationSurfaceKey, useSurfaceHostSelectionStore } =
    await import("@/stores/host/surface-host-selection-store");
  useSurfaceHostSelectionStore
    .getState()
    .setSelection(newConversationSurfaceKey(TASK_ID), hostId);
}

/** The account's computers list. */
async function listComputers(
  entries: ReadonlyArray<HostDirectoryEntry>,
): Promise<void> {
  const { installHostConnectionRegistrySource } =
    await import("@traycer-clients/shared/host-client/host-connection-registry");
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) =>
        entries.find((entry) => entry.hostId === hostId) ?? null,
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
}

/** The computers list, with the Traycer each computer last reported. */
function reportVersions(
  versions: Readonly<Record<string, string>>,
): Promise<void> {
  return listComputers(
    Object.entries(versions).map(([hostId, version]) => ({
      ...mockRemoteHostEntry,
      hostId,
      version,
    })),
  );
}

/** Presses New bot and reads the computer of its tab and its stored draft. */
async function newBotHosts(
  app: App,
): Promise<{ readonly tab: string; readonly draft: string | undefined }> {
  app.createTaskBot();
  const [{ ref }] = await app.draftTabsOpen(1);
  return { tab: ref.hostId, draft: (await app.storedDraft(ref.id))?.hostId };
}

describe("the computer New bot opens on", () => {
  it("is the one picked for the task, over its bots' and the task's own", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    await pickForTask(OTHER_HOST_ID);

    expect(await newBotHosts(app)).toEqual({
      tab: OTHER_HOST_ID,
      draft: OTHER_HOST_ID,
    });
  });

  it("is the one every live bot is on when none was picked", async () => {
    const app = await boot();
    app.putRows([
      () => chatRow(BOT_ID, {}, OTHER_HOST_ID),
      () => chatRow("bot-b", {}, OTHER_HOST_ID),
      (hostId) =>
        chatRow("bot-archived", { archived: true, archivedAt: 3 }, hostId),
    ]);

    expect(await newBotHosts(app)).toEqual({
      tab: OTHER_HOST_ID,
      draft: OTHER_HOST_ID,
    });
  });

  it("is the task's own when its live bots are on several", async () => {
    const app = await boot();
    app.putRows([
      () => chatRow(BOT_ID, {}, OTHER_HOST_ID),
      (hostId) => chatRow("bot-b", {}, hostId),
    ]);

    expect(await newBotHosts(app)).toEqual({
      tab: app.taskHostId,
      draft: app.taskHostId,
    });
  });

  it("follows the only bot until that bot is deleted, then is the task's own again", async () => {
    const app = await boot();
    const { getOpenEpicRegistry } =
      await import("@/lib/registries/epic-session-registry");
    const task = getOpenEpicRegistry().peek(TASK_ID);
    if (task === null) throw new Error("expected the task to be open");
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);
    const { draft: besideTheBot } = await newBotHosts(app);
    expect(besideTheBot).toBe(OTHER_HOST_ID);

    // What a confirmed delete applies to the task's store.
    task.store.getState().applyConfirmedChatMutation({
      kind: "remove",
      chatId: BOT_ID,
      ownerUserId: OWNER_ID,
      originHostId: OTHER_HOST_ID,
    });
    expect(app.taskChatIds()).toEqual([]);
    app.createTaskBot();
    const tabs = await app.draftTabsOpen(2);

    // The draft left on the bot's computer is not reused for the task's.
    expect(tabs.map(({ ref }) => ref.hostId).toSorted()).toEqual(
      [app.taskHostId, OTHER_HOST_ID].toSorted(),
    );
  });

  it("passes over a picked computer the account no longer lists", async () => {
    const app = await boot();
    const { mountTestSelectionAuthority } =
      await import("@/lib/host/test-support/selection-authority-fixture");
    const listed = [app.taskHostId, OTHER_HOST_ID];
    mountTestSelectionAuthority({
      accountId: OWNER_ID,
      hosts: listed.map((hostId): HostFleetEntry => ({
        hostId,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      })),
      readyComputers: listed,
    }).publishRegistry(listed);
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);
    await pickForTask(DEPARTED_HOST_ID);

    expect(await newBotHosts(app)).toEqual({
      tab: OTHER_HOST_ID,
      draft: OTHER_HOST_ID,
    });
  });

  it("passes over a picked server pool, which is no computer", async () => {
    const app = await boot();
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);
    await pickForTask(POOL_HOST_ID);

    expect(await newBotHosts(app)).toEqual({
      tab: OTHER_HOST_ID,
      draft: OTHER_HOST_ID,
    });
  });

  it("passes over the only bots' computer while it needs an update", async () => {
    const app = await boot();
    await reportVersions({
      [app.taskHostId]: "2.0.8",
      [OTHER_HOST_ID]: "1.5.4",
    });
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);

    expect(await newBotHosts(app)).toEqual({
      tab: app.taskHostId,
      draft: app.taskHostId,
    });
  });

  it("passes over a picked computer while it needs an update, and returns to it once updated", async () => {
    const app = await boot();
    await reportVersions({
      [app.taskHostId]: "2.0.8",
      [OTHER_HOST_ID]: "1.5.5",
    });
    await pickForTask(OTHER_HOST_ID);
    expect((await newBotHosts(app)).draft).toBe(app.taskHostId);

    await reportVersions({
      [app.taskHostId]: "2.0.8",
      [OTHER_HOST_ID]: "2.0.8",
    });
    app.createTaskBot();
    const tabs = await app.draftTabsOpen(2);

    expect(tabs.map(({ ref }) => ref.hostId).toSorted()).toEqual(
      [app.taskHostId, OTHER_HOST_ID].toSorted(),
    );
  });

  it("keeps a sleeping sandbox that last reported an older Traycer, since waking it updates it", async () => {
    const app = await boot();
    await listComputers([
      stoppedSandboxEntry(
        listedComputerEntry(OTHER_HOST_ID, "Sandbox", "offline"),
      ),
    ]);
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);

    expect((await newBotHosts(app)).draft).toBe(OTHER_HOST_ID);
  });

  it("keeps a computer behind this app that it still talks to", async () => {
    const app = await boot();
    await reportVersions({
      [app.taskHostId]: "2.0.8",
      [OTHER_HOST_ID]: "2.0.0",
    });
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);

    expect((await newBotHosts(app)).draft).toBe(OTHER_HOST_ID);
  });

  it("is chosen as before when every computer needs an update", async () => {
    const app = await boot();
    await reportVersions({
      [app.taskHostId]: "1.5.4",
      [OTHER_HOST_ID]: "1.5.4",
    });
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);

    expect((await newBotHosts(app)).draft).toBe(OTHER_HOST_ID);
  });
});

describe("an unused New bot draft whose computer was switched", () => {
  it("is focused by the next press on its new computer", async () => {
    const app = await boot();
    const { setChatDraftHost } =
      await import("@/stores/task-bots/chat-draft-store");
    const { useEpicCanvasStore } = await import("@/stores/epics/canvas/store");
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.createTaskBot();
    const [bot] = await app.draftTabsOpen(1);
    await setChatDraftHost({ userId: OWNER_ID, id: bot.ref.id }, OTHER_HOST_ID);
    useEpicCanvasStore
      .getState()
      .updateChatDraftTileHost(TASK_ID, bot.ref.id, OTHER_HOST_ID);
    await pickForTask(OTHER_HOST_ID);
    app.startFreshThread();
    await app.draftTabsOpen(2);
    expect(app.focusedInstanceId()).not.toBe(bot.ref.instanceId);

    app.createTaskBot();
    // A second draft would settle this wait as well, and fail below.
    await untilClockless(
      () =>
        app.focusedInstanceId() === bot.ref.instanceId ||
        app.draftTabs().length > 2,
    );

    expect(app.focusedInstanceId()).toBe(bot.ref.instanceId);
    expect(app.draftTabs()).toHaveLength(2);
    expect(
      app.draftTabs().find(({ ref }) => ref.id === bot.ref.id)?.ref.hostId,
    ).toBe(OTHER_HOST_ID);
  });
});

describe("the computer a thread opens on", () => {
  it("is its bot's, fresh or from a message, whatever was picked for the task", async () => {
    const app = await boot();
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);
    await pickForTask(app.taskHostId);

    app.startFreshThread();
    await app.draftTabsOpen(1);
    app.startThreadFrom("bot-message-1", "Why is the export slow?");
    const tabs = await app.draftTabsOpen(2);

    expect(tabs.map(({ ref }) => ref.hostId)).toEqual([
      OTHER_HOST_ID,
      OTHER_HOST_ID,
    ]);
    const drafts = await Promise.all(
      tabs.map(({ ref }) => app.storedDraft(ref.id)),
    );
    expect(drafts.map((draft) => draft?.hostId)).toEqual([
      OTHER_HOST_ID,
      OTHER_HOST_ID,
    ]);
  });
});

describe("a new bot begun for a service", () => {
  /** Begins one on one of `hostIds` and reads its tab and stored draft. */
  async function begin(app: App, hostIds: readonly string[]) {
    const { createTaskBotWithDraft } =
      await import("@/lib/bots-in-tasks/start-thread");
    createTaskBotWithDraft(TASK_ID, "Add a webhook: ", hostIds);
    const [{ ref }] = await app.draftTabsOpen(1);
    return { tab: ref.hostId, draft: await app.storedDraft(ref.id) };
  }

  it("opens with the text in its box, ready to be finished", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    const { draft } = await begin(app, [app.taskHostId]);

    expect(draft?.content).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Add a webhook: " }],
        },
      ],
    });
  });

  it("opens on the task's pick when that computer is one it may start on", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    await pickForTask(OTHER_HOST_ID);

    const { tab, draft } = await begin(app, [app.taskHostId, OTHER_HOST_ID]);

    expect(tab).toBe(OTHER_HOST_ID);
    expect(draft?.hostId).toBe(OTHER_HOST_ID);
  });

  it("never opens on a computer it may not start on, though the pick and every bot are there", async () => {
    const app = await boot();
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);
    await pickForTask(OTHER_HOST_ID);

    const { tab, draft } = await begin(app, [app.taskHostId]);

    expect(tab).toBe(app.taskHostId);
    expect(draft?.hostId).toBe(app.taskHostId);
  });

  it("opens on the first computer it may start on when none of the usual ones is one", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    const { tab, draft } = await begin(app, ["first-host", "second-host"]);

    expect(tab).toBe("first-host");
    expect(draft?.hostId).toBe("first-host");
  });
});
