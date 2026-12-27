/**
 * The computer a New bot draft opens on (`newBotHost`, through the draft tab's
 * press), and that a thread's draft stays on its bot's whatever was picked for
 * the task's new bots.
 */
import "./start-thread-stubs";
import { describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { untilClockless } from "@/__tests__/until-clockless";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostFleetEntry } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxRow } from "@/lib/composer/__tests__/new-bot-host-fixture";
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

/** Picks `hostId` as the computer for this task's next new bot. */
async function pickForTask(hostId: string): Promise<void> {
  const { newBotSurfaceKey, useSurfaceHostSelectionStore } =
    await import("@/stores/host/surface-host-selection-store");
  useSurfaceHostSelectionStore
    .getState()
    .setSelection(newBotSurfaceKey(TASK_ID), hostId);
}

/** Lists the task's computer and `OTHER_HOST_ID`, both ready, the task's serving. */
async function listBothComputers(app: App): Promise<void> {
  await app.listHosts(
    [
      hostScopeOptionFixture({ hostId: app.taskHostId }),
      hostScopeOptionFixture({ hostId: OTHER_HOST_ID }),
    ],
    app.taskHostId,
    [app.taskHostId, OTHER_HOST_ID],
  );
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
async function newBotHosts(app: App): Promise<{
  readonly tab: string;
  readonly draft: string | undefined;
  readonly chosenBy: string | undefined;
}> {
  app.createTaskBot();
  const [{ ref }] = await app.draftTabsOpen(1);
  const stored = await app.storedDraft(ref.id);
  return {
    tab: ref.hostId,
    draft: stored?.hostId,
    chosenBy: stored?.hostChosenBy,
  };
}

describe("the computer New bot opens on", () => {
  it("is the one the person's newest bot is on, which the rule moves later", async () => {
    const app = await boot();
    await listBothComputers(app);
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);

    expect(await newBotHosts(app)).toEqual({
      tab: OTHER_HOST_ID,
      draft: OTHER_HOST_ID,
      chosenBy: "rule",
    });
  });

  it("is the one picked for the task, over its last used", async () => {
    const app = await boot();
    await listBothComputers(app);
    app.putRows([() => chatRow(BOT_ID, {}, app.taskHostId)]);
    await pickForTask(OTHER_HOST_ID);

    expect(await newBotHosts(app)).toMatchObject({
      tab: OTHER_HOST_ID,
      draft: OTHER_HOST_ID,
    });
  });

  it("is the serving computer in a task with no bot of the person's", async () => {
    const app = await boot();
    await listBothComputers(app);
    app.putRows([(hostId) => chatRow(BOT_ID, { chatKind: "thread" }, hostId)]);

    expect(await newBotHosts(app)).toMatchObject({ tab: app.taskHostId });
  });

  it("is 'no computer' when nothing can take the bot, and the rule still owns it", async () => {
    const app = await boot();
    await app.listHosts([], null, []);

    expect(await newBotHosts(app)).toEqual({
      tab: POOL_HOST_ID,
      draft: POOL_HOST_ID,
      chosenBy: "rule",
    });
  });

  it("passes over a picked computer the account no longer lists", async () => {
    const app = await boot();
    const { mountTestSelectionAuthority } =
      await import("@/lib/host/test-support/selection-authority-fixture");
    await listBothComputers(app);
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

    expect(await newBotHosts(app)).toMatchObject({ tab: OTHER_HOST_ID });
  });

  it("passes over a picked server pool, which is no computer", async () => {
    const app = await boot();
    await listBothComputers(app);
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);
    await pickForTask(POOL_HOST_ID);

    expect(await newBotHosts(app)).toMatchObject({ tab: OTHER_HOST_ID });
  });

  it("passes over the newest bot's computer while it needs an update", async () => {
    const app = await boot();
    await listBothComputers(app);
    await reportVersions({
      [app.taskHostId]: "2.0.8",
      [OTHER_HOST_ID]: "1.5.4",
    });
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);

    expect(await newBotHosts(app)).toMatchObject({ tab: app.taskHostId });
  });

  it("keeps a computer behind this app that it still talks to", async () => {
    const app = await boot();
    await listBothComputers(app);
    await reportVersions({
      [app.taskHostId]: "2.0.8",
      [OTHER_HOST_ID]: "2.0.0",
    });
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);

    expect(await newBotHosts(app)).toMatchObject({ tab: OTHER_HOST_ID });
  });

  it("is none when every computer needs an update", async () => {
    const app = await boot();
    await listBothComputers(app);
    await reportVersions({
      [app.taskHostId]: "1.5.4",
      [OTHER_HOST_ID]: "1.5.4",
    });
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);

    expect(await newBotHosts(app)).toMatchObject({ tab: POOL_HOST_ID });
  });

  it("passes over a sleeping sandbox the newest bot is on", async () => {
    const app = await boot();
    await app.listHosts(
      [
        hostScopeOptionFixture({ hostId: app.taskHostId }),
        sandboxRow(OTHER_HOST_ID, {
          owner: { kind: "own" },
          state: "suspended",
          summary: {},
          frozen: false,
        }),
      ],
      app.taskHostId,
      [app.taskHostId, OTHER_HOST_ID],
    );
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);

    expect(await newBotHosts(app)).toMatchObject({ tab: app.taskHostId });
  });
});

const MESSAGE: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Watch Sentry" }] },
  ],
};

/** Saves a new bot with `MESSAGE` and reads its returned tab and stored draft. */
async function draftedBot(app: App) {
  const { draftTaskBot } = await import("@/lib/bots-in-tasks/start-thread");
  const tab = await draftTaskBot(TASK_ID, MESSAGE);
  return { tab, stored: await app.storedDraft(tab.id) };
}

describe("a new bot saved with its message written", () => {
  it("is on the computer picked for the task, over its last used", async () => {
    const app = await boot();
    await listBothComputers(app);
    app.putRows([() => chatRow(BOT_ID, {}, app.taskHostId)]);
    await pickForTask(OTHER_HOST_ID);

    const { tab, stored } = await draftedBot(app);

    expect(tab.hostId).toBe(OTHER_HOST_ID);
    expect(stored).toMatchObject({
      hostId: OTHER_HOST_ID,
      hostChosenBy: "rule",
      content: MESSAGE,
    });
  });

  it("is on 'no computer' when nothing can take the bot, and the rule still owns it", async () => {
    const app = await boot();
    await app.listHosts([], null, []);

    const { tab, stored } = await draftedBot(app);

    expect(tab.hostId).toBe(POOL_HOST_ID);
    expect(stored).toMatchObject({
      hostId: POOL_HOST_ID,
      hostChosenBy: "rule",
    });
  });

  it("opens no tab by itself", async () => {
    const app = await boot();

    await draftedBot(app);

    expect(app.draftTabs()).toEqual([]);
  });
});

describe("an unused New bot draft", () => {
  it("is focused by the next press wherever the rule would put a new one", async () => {
    const app = await boot();
    await listBothComputers(app);
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    app.createTaskBot();
    const [unused] = await app.draftTabsOpen(1);
    app.startFreshThread();
    await app.draftTabsOpen(2);
    app.putRows([() => chatRow("bot-b", { createdAt: 5 }, OTHER_HOST_ID)]);
    expect(app.focusedInstanceId()).not.toBe(unused.ref.instanceId);

    app.createTaskBot();
    // A third draft would settle this wait as well, and fail below.
    await untilClockless(
      () =>
        app.focusedInstanceId() === unused.ref.instanceId ||
        app.draftTabs().length > 2,
    );

    expect(app.focusedInstanceId()).toBe(unused.ref.instanceId);
    expect(app.draftTabs()).toHaveLength(2);
  });

  it("is not reused once a person picked its computer", async () => {
    const app = await boot();
    await listBothComputers(app);
    const { setChatDraftHost } =
      await import("@/stores/task-bots/chat-draft-store");
    app.createTaskBot();
    const [picked] = await app.draftTabsOpen(1);
    await setChatDraftHost(
      { userId: OWNER_ID, id: picked.ref.id },
      OTHER_HOST_ID,
      "person",
    );

    app.createTaskBot();
    const tabs = await app.draftTabsOpen(2);

    expect(tabs.map(({ ref }) => ref.id)).toContain(picked.ref.id);
    expect((await app.storedDraft(picked.ref.id))?.hostChosenBy).toBe("person");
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
    createTaskBotWithDraft(TASK_ID, "Add a webhook.", hostIds);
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
          content: [{ type: "text", text: "Add a webhook." }],
        },
      ],
    });
    expect(draft?.selection).toEqual({
      from: 1,
      to: "Add a webhook.".length + 1,
    });
  });

  it("opens on the task's pick when that computer is one it may start on", async () => {
    const app = await boot();
    await listBothComputers(app);
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);
    await pickForTask(OTHER_HOST_ID);

    const { tab, draft } = await begin(app, [app.taskHostId, OTHER_HOST_ID]);

    expect(tab).toBe(OTHER_HOST_ID);
    expect(draft?.hostId).toBe(OTHER_HOST_ID);
  });

  it("never opens on a computer it may not start on, though the pick and every bot are there", async () => {
    const app = await boot();
    await listBothComputers(app);
    app.putRows([() => chatRow(BOT_ID, {}, OTHER_HOST_ID)]);
    await pickForTask(OTHER_HOST_ID);

    const { tab, draft } = await begin(app, [app.taskHostId]);

    expect(tab).toBe(app.taskHostId);
    expect(draft?.hostId).toBe(app.taskHostId);
    // Kept there: the rule never moves it to a computer it may not start on.
    expect(draft?.hostChosenBy).toBe("person");
  });

  it("opens on the first computer it may start on when none of the usual ones is one", async () => {
    const app = await boot();
    app.putRows([(hostId) => chatRow(BOT_ID, {}, hostId)]);

    const { tab, draft } = await begin(app, ["first-host", "second-host"]);

    expect(tab).toBe("first-host");
    expect(draft?.hostId).toBe("first-host");
  });
});
