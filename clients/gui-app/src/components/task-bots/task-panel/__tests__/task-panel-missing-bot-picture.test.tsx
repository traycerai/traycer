import { act, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  ENABLED_TELEGRAM,
  NOT_CONNECTED_SLACK,
  STAMP,
  createServer,
  opsOf,
  signIn,
  signOut,
  storedPicture,
  withoutPictureRoutes,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  closeBotSettings,
  openBotSettings,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { chatMascot, savedChatAppearance } from "@/lib/task-bots/mascot-mark";
import { mascotPng } from "@/lib/task-bots/mascot-png";
import {
  bot,
  botRow,
  botsListState,
  cleanupBotsListAfterEach,
  EPIC_ID,
  mountBotsList,
  OWNER,
  resetBotsListBeforeEach,
  type MountedPanel,
} from "./task-panel-bots-list-test-fixture";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

// The bot's settings ask it, and no computer is behind this panel.
vi.mock("@/hooks/environment/use-may-change-connectors", () => ({
  useMayChangeConnectors: () => false,
}));

const KEY = { taskId: EPIC_ID, botOwnerKey: OWNER, botChatId: "b1" } as const;
const LOOK = savedChatAppearance("b1", null);
const NEW_LOOK = { ...LOOK, color: "#123456" };

let locks: FakeWebLocks;

beforeEach(() => {
  locks = installFakeWebLocks();
  resetBotsListBeforeEach();
  signIn(OWNER);
});

afterEach(() => {
  cleanupBotsListAfterEach();
  signOut();
  locks.restore();
});

/** The panel over one bot of the person's, whose settings `server` answers. */
function mountPanel(server: Server): MountedPanel {
  botsListState.connectors = server.client;
  const mounted = mountBotsList([{ ...bot("b1", 1), appearance: LOOK }]);
  botRow("b1");
  return mounted;
}

/** The row leaves the screen and is drawn again, as when the panel is reopened. */
function showAgain(mounted: MountedPanel): void {
  mounted.view.rerender(mounted.panelTree("unmounted"));
  mounted.view.rerender(mounted.panelTree("visible"));
  botRow("b1");
}

function opsSent(server: Server): string[] {
  return server.requests.map((request) => request.op);
}

/** The ask a showing began holds its lock until its last request is answered. */
async function settle(): Promise<void> {
  await waitFor(() => {
    expect(locks.heldNames()).toEqual([]);
  });
}

function saveNewLook(): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.setState(({ chats }) => ({
      chats: {
        ...chats,
        byId: {
          ...chats.byId,
          b1: { ...chats.byId.b1, appearance: NEW_LOOK },
        },
      },
    }));
  });
}

describe("the picture of a bot that has none stored", () => {
  it("is sent when its row first shows, drawn from its saved look, and not again when the row is drawn again", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    const mounted = mountPanel(server);

    await waitFor(() => {
      expect(server.state.picture.pictureId).toBe("picture-1");
    });
    expect(opsSent(server)).toEqual([
      "picture.get",
      "channels.list",
      "picture.stage",
      "picture.update",
    ]);
    expect(opsOf(server, "picture.stage")).toEqual([
      {
        op: "picture.stage",
        upload: {
          ...KEY,
          pngBase64: encodeBase64(mascotPng(chatMascot("b1", LOOK))),
          expectedUpdatedAt: STAMP,
          source: await botPictureSourceOf(LOOK),
        },
      },
    ]);
    showAgain(mounted);
    await settle();
    expect(opsSent(server)).toHaveLength(4);
  });

  it("is sent where the shell has no Web Locks", async () => {
    locks.remove();
    const server = createServer({ channels: [ENABLED_SLACK] });
    mountPanel(server);

    await waitFor(() => {
      expect(server.state.picture.pictureId).toBe("picture-1");
    });
  });

  it("is drawn from the look the bot has when its turn comes", async () => {
    const grant = locks.holdGrants();
    const server = createServer({ channels: [ENABLED_SLACK] });
    mountPanel(server);
    saveNewLook();

    grant();
    await waitFor(() => {
      expect(server.state.picture.source).not.toBeNull();
    });
    expect(server.state.picture.source).toBe(
      await botPictureSourceOf(NEW_LOOK),
    );
  });

  it("is not named when another look is saved while it uploads, and is sent for that look when the row next shows", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      pictureStageGate: gate.promise,
    });
    const mounted = mountPanel(server);
    await waitFor(() => {
      expect(opsOf(server, "picture.stage")).toHaveLength(1);
    });
    saveNewLook();
    gate.resolve();
    await settle();
    expect(opsOf(server, "picture.update")).toEqual([]);

    showAgain(mounted);
    await waitFor(() => {
      expect(server.state.picture.source).not.toBeNull();
    });
    expect(server.state.picture.source).toBe(
      await botPictureSourceOf(NEW_LOOK),
    );
  });

  it("is left alone when one is stored, whatever look it was drawn from", async () => {
    const stored = storedPicture("an-earlier-look");
    const server = createServer({ channels: [ENABLED_SLACK], picture: stored });
    mountPanel(server);

    await settle();
    expect(opsSent(server)).toEqual(["picture.get"]);
    expect(server.state.picture).toEqual(stored);
  });

  // A bot only on Discord has no channel, like one still to be connected.
  it.each([
    ["is in no chat service, or only on Discord", []],
    ["has Slack off", [DISABLED_SLACK]],
    ["has Slack not connected", [NOT_CONNECTED_SLACK]],
  ])("is sent while the bot %s", async (_name, channels) => {
    const server = createServer({ channels });
    mountPanel(server);

    await waitFor(() => {
      expect(server.state.picture.source).not.toBeNull();
    });
    expect(server.state.picture.source).toBe(await botPictureSourceOf(LOOK));
  });

  it.each([
    ["only in Telegram", NOT_CONNECTED_SLACK],
    ["in Telegram too", ENABLED_SLACK],
  ])("is not sent for a bot that is %s", async (_name, slack) => {
    const server = createServer({ channels: [slack, ENABLED_TELEGRAM] });
    mountPanel(server);

    await settle();
    expect(opsSent(server)).toEqual(["picture.get", "channels.list"]);
  });

  it("keeps the existing icon while Telegram alone is unread", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      channelsFailed: ["telegram"],
    });
    mountPanel(server);
    await settle();
    expect(opsSent(server)).toEqual(["picture.get", "channels.list"]);
  });

  it("asks a server without the picture routes once", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    withoutPictureRoutes(server);
    const mounted = mountPanel(server);
    await settle();
    showAgain(mounted);

    await settle();
    expect(opsSent(server)).toEqual(["picture.get"]);
  });

  it("is not sent again after a refusal", async () => {
    const server = createServer({
      channels: [ENABLED_SLACK],
      pictureStageFailure: { kind: "stale" },
    });
    const mounted = mountPanel(server);
    await waitFor(() => {
      expect(opsOf(server, "picture.stage")).toHaveLength(1);
    });
    showAgain(mounted);

    await settle();
    expect(opsSent(server)).toEqual([
      "picture.get",
      "channels.list",
      "picture.stage",
    ]);
  });

  it("asks nothing while the person's role on the task is not known", async () => {
    botsListState.permissionRole = null;
    const server = createServer({ channels: [ENABLED_SLACK] });
    mountPanel(server);

    await settle();
    expect(opsSent(server)).toEqual([]);
  });

  it("asks nothing for a bot that is another person's", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    botsListState.connectors = server.client;
    mountBotsList([{ ...bot("b1", 1), ownedByViewer: false }]);
    botRow("b1");

    await settle();
    expect(opsSent(server)).toEqual([]);
  });

  it("is sent by one of two open windows: the other waits its turn and finds it stored", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      pictureStageGate: gate.promise,
    });
    const mounted = mountPanel(server);
    await waitFor(() => {
      expect(opsOf(server, "picture.stage")).toHaveLength(1);
    });
    // Another window's client has asked about no bot yet.
    botsListState.connectors = server.newClient();
    mounted.view.rerender(mounted.panelTree("visible"));
    expect((await navigator.locks.query()).pending).toHaveLength(1);
    expect(opsOf(server, "picture.get")).toHaveLength(1);

    gate.resolve();
    await waitFor(() => {
      expect(opsOf(server, "picture.get")).toHaveLength(2);
    });
    await settle();
    expect(opsSent(server).filter((op) => op !== "picture.get")).toEqual([
      "channels.list",
      "picture.stage",
      "picture.update",
    ]);
  });

  it("waits for the bot's settings to close", async () => {
    const server = createServer({ channels: [ENABLED_SLACK] });
    openBotSettings(EPIC_ID, "b1", null, null);
    mountPanel(server);

    await settle();
    expect(opsOf(server, "picture.stage")).toEqual([]);
    act(() => closeBotSettings());
    await waitFor(() => {
      expect(server.state.picture.pictureId).toBe("picture-1");
    });
  });

  it("is not named when the bot's settings open while it uploads, and is sent once they close", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      channels: [ENABLED_SLACK],
      pictureStageGate: gate.promise,
    });
    mountPanel(server);
    await waitFor(() => {
      expect(opsOf(server, "picture.stage")).toHaveLength(1);
    });

    act(() => openBotSettings(EPIC_ID, "b1", null, null));
    gate.resolve();
    await settle();
    expect(opsOf(server, "picture.update")).toEqual([]);

    act(() => closeBotSettings());
    await waitFor(() => {
      expect(server.state.picture.pictureId).toBe("picture-2");
    });
  });
});
