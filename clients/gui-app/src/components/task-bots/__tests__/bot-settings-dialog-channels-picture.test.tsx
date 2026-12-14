import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  STAMP,
  storedPicture,
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  MASCOT_DEFAULT_COLORS,
  chatMascot,
  chatMascotColor,
  savedChatAppearance,
} from "@/lib/task-bots/mascot-mark";
import { mascotPng } from "@/lib/task-bots/mascot-png";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  host,
  EPIC_ID,
  OWNER_ID,
  BOT_ID,
  KEY,
  STORED,
  dialogState,
  openDialog,
  saveButton,
  setupDialogChannelsHooks,
} from "./bot-settings-dialog-channels-support";

// The host layer is not under test here: the dialog's own fields reach a host
// client, a support probe or a host mutation, none of which this suite can
// stand up without a host runtime. Each stub below answers "nothing to do" for
// the field it feeds, so only Name and the Channels section are live.
//
// - Support probe: reads the process-wide RPC tier plan, which only a booted
//   app sets. Answering false keeps Mascot and Description read-only and adds
//   no write to Save.
//   A test names the methods its host has in `host.methods`.
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: (
    _hostId: string | null,
    method: string | { readonly method: string },
  ) => host.methods.has(typeof method === "string" ? method : method.method),
}));
// - Host client and directory row: both resolve through a mounted host runtime.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => null,
  useHostDirectoryEntryForHostId: () => null,
}));
// - Host mutations and the rename commit: Save adds none of these writes here,
//   so they only have to exist.
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicArchiveChats: () => ({
    mutateAsync: async (input: {
      readonly chats: ReadonlyArray<{ readonly chatId: string }>;
    }) => {
      host.archived.push(...input.chats.map((chat) => chat.chatId));
      if (host.archiveGate !== null) await host.archiveGate;
      return input.chats.map(() => ({
        status: "fulfilled",
        value: { updated: true },
      }));
    },
  }),
}));
vi.mock(
  "@/hooks/epic/use-epic-set-chat-appearance-mutation",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-set-chat-appearance-mutation")
    >()),
    useEpicSetChatAppearance: () => ({
      mutateAsync: async (input: { readonly appearance: ChatAppearance }) => {
        host.appearanceWrites += 1;
        host.onAppearanceWrite(input.appearance);
        if (host.appearanceGate !== null) await host.appearanceGate;
        if (host.appearanceAnswerLost) {
          throw new Error("the host connection dropped");
        }
        return { updated: host.appearanceUpdated };
      },
    }),
  }),
);
vi.mock("@/components/epic-canvas/canvas/use-rename-canvas-tab", () => ({
  useRenameCanvasTabCommit: () => () => Promise.resolve(true),
}));
// - Archive's route: reads the record-write routing snapshot of a booted app.
vi.mock(
  "@/hooks/epic/use-epic-record-mutation-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-record-mutation-client")
    >()),
    useRecordWriteServingHostId: (hostId: string | null) => hostId,
  }),
);
// - The viewport query: jsdom has no media-query layout; the dialog form is
//   the one under test, not the phone sheet.
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => false,
}));

setupDialogChannelsHooks();

describe("the picture a Save of a changed look sends", () => {
  const MASCOT_FAILED = "Couldn't save Mascot. Save again to retry.";
  const MOVED = "2026-12-12T11:00:00.000Z";

  /** What the server had been sent when the host was asked to save the look. */
  let sentAtAppearance: ReadonlyArray<string> = [];

  beforeEach(() => {
    sentAtAppearance = [];
  });

  /** The host applies a look it is asked to save: the bot's saved appearance becomes it. */
  function hostSavesTheLook(server: Server): void {
    host.onAppearanceWrite = (appearance) => {
      sentAtAppearance = server.requests.map((request) => request.op);
      if (!host.appearanceUpdated) return;
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      act(() => {
        handle.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              [BOT_ID]: { ...state.chats.byId[BOT_ID], appearance },
            },
          },
        }));
      });
    };
  }

  /** A swatch of the dialog's quick row other than the colour the bot has. */
  function otherSwatch(): { readonly name: string; readonly hex: string } {
    const own = chatMascotColor(BOT_ID, null);
    const other = MASCOT_DEFAULT_COLORS.find((color) => color.hex !== own);
    if (other === undefined) throw new Error("no other swatch");
    return other;
  }

  /** The appearance the dialog saves once `otherSwatch` is picked. */
  function pickedAppearance(): ChatAppearance {
    return { ...savedChatAppearance(BOT_ID, null), color: otherSwatch().hex };
  }

  /** The upload the dialog sends for the picked look, against `expectedUpdatedAt`. */
  async function pickedUpload(expectedUpdatedAt: string): Promise<{
    readonly op: "picture.stage";
    readonly upload: {
      readonly taskId: string;
      readonly botOwnerKey: string;
      readonly botChatId: string;
      readonly pngBase64: string;
      readonly expectedUpdatedAt: string;
      readonly source: string;
    };
  }> {
    const appearance = pickedAppearance();
    return {
      op: "picture.stage",
      upload: {
        ...KEY,
        pngBase64: encodeBase64(mascotPng(chatMascot(BOT_ID, appearance))),
        expectedUpdatedAt,
        source: await botPictureSourceOf(appearance),
      },
    };
  }

  /** The dialog with its reads answered, the picture read included when the routes are on. */
  async function openReady(
    server: Server,
    pictureRoutes: boolean,
  ): Promise<HTMLElement> {
    host.methods.add("epic.setChatAppearance");
    hostSavesTheLook(server);
    openDialog(server, OWNER_ID, pictureRoutes);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("region", { name: "Channels" });
    if (server.state.bindings.length > 0) {
      await within(dialog).findByText("general");
    }
    await waitFor(() => {
      expect(dialogState.queryClient.isFetching()).toBe(0);
      if (pictureRoutes) {
        expect(opsOf(server, "picture.get").length).toBeGreaterThan(0);
      }
    });
    return dialog;
  }

  async function pickOtherMascot(
    user: UserEvent,
    dialog: HTMLElement,
  ): Promise<void> {
    await user.click(
      within(dialog).getByRole("button", {
        name: `Mascot: ${otherSwatch().name}`,
      }),
    );
  }

  function newServer(init: Partial<Server["state"]>): Server {
    return createServer({
      channels: [ENABLED_SLACK],
      bindings: [STORED],
      ...init,
    });
  }

  function newUser(): UserEvent {
    return userEvent.setup({
      advanceTimers: (milliseconds) => vi.advanceTimersByTime(milliseconds),
    });
  }

  /** Every picture write the server was sent, in order; the reads are not counted. */
  function pictureWrites(server: Server): string[] {
    return server.requests
      .map((request) => request.op)
      .filter((op) => op === "picture.stage" || op === "picture.update");
  }

  async function closed(): Promise<void> {
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toBeNull();
    });
  }

  it("writes the appearance first, then stages the new look with its source against the picture read's version and names it under that version, and closes", async () => {
    const server = newServer({});
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(
      sentAtAppearance.filter(
        (op) => op !== "picture.get" && op.startsWith("picture."),
      ),
    ).toEqual([]);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toEqual([
      {
        op: "picture.update",
        write: { ...KEY, pictureId: "picture-1", expectedUpdatedAt: STAMP },
      },
    ]);
  });

  it("sends no picture request, and fails the Save on Mascot, when the host does not save the look", async () => {
    host.appearanceUpdated = false;
    const server = newServer({});
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
  });

  it("publishes on the next Save, without writing the look again, when the host applied it and its answer was lost", async () => {
    host.appearanceAnswerLost = true;
    const server = newServer({});
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toHaveLength(1);
  });

  it("sends no picture when the stored one was drawn from the saved look, and closes", async () => {
    dialogState.storedAppearance = savedChatAppearance(BOT_ID, null);
    const server = newServer({
      picture: storedPicture(
        await botPictureSourceOf(dialogState.storedAppearance),
      ),
    });
    const user = userEvent.setup();
    await openReady(server, true);

    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(0);
    expect(pictureWrites(server)).toEqual([]);
  });

  it("publishes the saved look, without writing it again, when the stored picture has no source", async () => {
    dialogState.storedAppearance = savedChatAppearance(BOT_ID, null);
    const server = newServer({ picture: storedPicture(null) });
    const user = userEvent.setup();
    await openReady(server, true);

    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(0);
    expect(pictureWrites(server)).toEqual(["picture.stage", "picture.update"]);
    expect(opsOf(server, "picture.stage")[0]).toMatchObject({
      upload: {
        source: await botPictureSourceOf(dialogState.storedAppearance),
      },
    });
  });

  it("writes the changed look and leaves the stored picture alone while Slack is off", async () => {
    const stored = storedPicture("an-earlier-look");
    const server = newServer({
      channels: [DISABLED_SLACK],
      bindings: [],
      picture: stored,
    });
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    expect(server.state.picture).toEqual(stored);
  });

  it("fails the Save on Mascot, with no stage, while the picture read has failed; once it recovers, Save again publishes without writing the look again", async () => {
    const server = newServer({ pictureFailure: { kind: "unavailable" } });
    host.methods.add("epic.setChatAppearance");
    hostSavesTheLook(server);
    openDialog(server, OWNER_ID, true);
    const user = userEvent.setup();
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("general");
    await waitFor(() => {
      expect(opsOf(server, "picture.get").length).toBeGreaterThan(0);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    server.state.pictureFailure = null;
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "picture"],
      });
    });
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toHaveLength(1);
  });

  /** What the channels read holds now: its status and the answer it keeps. */
  function channelsRead(): Array<{ status: string; data: unknown }> {
    return dialogState.queryClient
      .getQueryCache()
      .findAll({ queryKey: ["bot-connector-settings", "channels"] })
      .map((query) => ({ status: query.state.status, data: query.state.data }));
  }

  async function readChannelsAgain(): Promise<void> {
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "channels"],
      });
    });
  }

  /** Slack was shown enabled, its picture is another look's, and the host write is held. */
  async function saveWithHeldHostWrite(server: Server): Promise<{
    readonly dialog: HTMLElement;
    readonly release: () => void;
  }> {
    const gate = Promise.withResolvers<void>();
    host.appearanceGate = gate.promise;
    const user = userEvent.setup();
    const dialog = await openReady(server, true);
    await pickOtherMascot(user, dialog);
    await user.click(saveButton());
    await waitFor(() => {
      expect(host.appearanceWrites).toBe(1);
    });
    return { dialog, release: gate.resolve };
  }

  it("fails the Save on Mascot, with no stage, while the last channels read failed though Slack was shown enabled; once it recovers, Save again publishes without writing the look again", async () => {
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const user = userEvent.setup();
    const dialog = await openReady(server, true);
    server.state.channelsFailure = { kind: "unavailable" };
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["error"]);
    });

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    server.state.channelsFailure = null;
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["success"]);
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toHaveLength(1);
  });

  it("fails the Save on Mascot, with no stage, when the channels read fails while the host write is held; Save again then publishes without writing the look again", async () => {
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const { dialog, release } = await saveWithHeldHostWrite(server);
    server.state.channelsFailure = { kind: "unavailable" };
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["error"]);
    });

    release();

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    server.state.channelsFailure = null;
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["success"]);
      expect(saveButton().disabled).toBe(false);
    });
    await userEvent.setup().click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toHaveLength(1);
  });

  it("closes the Save, with no picture sent, when Slack is turned off while the host write is held", async () => {
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const { release } = await saveWithHeldHostWrite(server);
    server.state.channels = [DISABLED_SLACK];
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.data)).toEqual([
        [DISABLED_SLACK],
      ]);
    });

    release();

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
  });

  /** Slack was shown enabled, its picture is another look's, and the stage's answer is held. */
  async function saveWithHeldStage(server: Server): Promise<{
    readonly dialog: HTMLElement;
    readonly release: () => void;
  }> {
    const gate = Promise.withResolvers<void>();
    server.state.pictureStageGate = gate.promise;
    const user = userEvent.setup();
    const dialog = await openReady(server, true);
    await pickOtherMascot(user, dialog);
    await user.click(saveButton());
    await waitFor(() => {
      expect(opsOf(server, "picture.stage")).toHaveLength(1);
    });
    return { dialog, release: gate.resolve };
  }

  it("closes the Save, with no picture sent, when Slack turns off while the host write is held, though the picture read had failed", async () => {
    const server = newServer({
      picture: storedPicture("an-earlier-look"),
      pictureFailure: { kind: "unavailable" },
    });
    const { release } = await saveWithHeldHostWrite(server);
    server.state.channels = [DISABLED_SLACK];
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.data)).toEqual([
        [DISABLED_SLACK],
      ]);
    });

    release();

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
  });

  it("closes the Save, with the staged picture left unnamed, when Slack turns off while the stage's answer is held", async () => {
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const { release } = await saveWithHeldStage(server);
    server.state.channels = [DISABLED_SLACK];
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.data)).toEqual([
        [DISABLED_SLACK],
      ]);
    });

    release();

    await closed();
    expect(opsOf(server, "picture.stage")).toHaveLength(1);
    expect(opsOf(server, "picture.update")).toEqual([]);
  });

  it("fails the Save on Mascot, without naming the staged picture, when the channels read fails while the stage's answer is held; Save again stages anew and names it without writing the look again", async () => {
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const { dialog, release } = await saveWithHeldStage(server);
    server.state.channelsFailure = { kind: "unavailable" };
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["error"]);
    });

    release();

    await within(dialog).findByText(MASCOT_FAILED);
    expect(opsOf(server, "picture.stage")).toHaveLength(1);
    expect(opsOf(server, "picture.update")).toEqual([]);
    server.state.channelsFailure = null;
    await readChannelsAgain();
    await waitFor(() => {
      expect(channelsRead().map((read) => read.status)).toEqual(["success"]);
      expect(saveButton().disabled).toBe(false);
    });
    await userEvent.setup().click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toHaveLength(2);
    expect(opsOf(server, "picture.stage")[1]).toEqual(
      await pickedUpload(STAMP),
    );
    expect(opsOf(server, "picture.update")).toEqual([
      {
        op: "picture.update",
        write: { ...KEY, pictureId: "picture-2", expectedUpdatedAt: STAMP },
      },
    ]);
  });

  it("keeps the dialog open when the upload fails after the host saved the look; Save again sends the picture without writing the look again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = newServer({ pictureStageFailure: { kind: "unavailable" } });
    const user = newUser();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual(["picture.stage"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(pictureWrites(server)).toEqual(["picture.stage"]);
    server.state.pictureStageFailure = null;
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([
      "picture.stage",
      "picture.stage",
      "picture.update",
    ]);
    expect(opsOf(server, "picture.stage")[1]).toEqual(
      await pickedUpload(STAMP),
    );
  });

  it("sends the naming once, never again, when it lost to newer settings; Save again stages against the fresh version without writing the look again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = newServer({});
    server.state.onPictureStaged = () => {
      // Another writer moves the settings after the stage answered.
      server.state.onPictureStaged = null;
      server.state.picture = { ...server.state.picture, updatedAt: MOVED };
    };
    const user = newUser();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    await waitFor(() => {
      expect(opsOf(server, "picture.get")).toHaveLength(2);
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual(["picture.stage", "picture.update"]);
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());

    await closed();
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")[1]).toEqual(
      await pickedUpload(MOVED),
    );
    expect(opsOf(server, "picture.update")[1]).toEqual({
      op: "picture.update",
      write: { ...KEY, pictureId: "picture-2", expectedUpdatedAt: MOVED },
    });
  });

  it("counts a naming whose answer was lost as landed when the settings now name the picture, with one update", async () => {
    const server = newServer({ pictureUpdateLost: true });
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await closed();
    expect(opsOf(server, "picture.update")).toHaveLength(1);
    expect(server.state.picture.pictureId).toBe("picture-1");
    expect(host.appearanceWrites).toBe(1);
  });

  it("sends no picture request when the server does not serve the picture routes", async () => {
    const server = newServer({});
    const user = userEvent.setup();
    const dialog = await openReady(server, false);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await closed();
    expect(
      server.requests.filter((request) => request.op.startsWith("picture.")),
    ).toEqual([]);
    expect(host.appearanceWrites).toBe(1);
  });

  it("sends no naming, and fails the Save, when the sign-in moved to another account after the host saved the look", async () => {
    const server = newServer({});
    server.state.onPictureStaged = () => {
      server.moveClientIdentity("user-2");
    };
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await within(dialog).findByText(MASCOT_FAILED);
    expect(host.appearanceWrites).toBe(1);
    expect(opsOf(server, "picture.stage")).toHaveLength(1);
    expect(opsOf(server, "picture.update")).toEqual([]);
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      taskId: EPIC_ID,
      botChatId: BOT_ID,
    });
  });
});
