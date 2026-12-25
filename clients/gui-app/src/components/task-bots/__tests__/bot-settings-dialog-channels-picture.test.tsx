import {
  host,
  EPIC_ID,
  OWNER_ID,
  BOT_ID,
  KEY,
  STORED,
  dialogState,
  openDialog,
  openWindow,
  saveButton,
  setupDialogChannelsHooks,
  writesSettled,
} from "./bot-settings-dialog-channels-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import { encodeBase64 } from "@traycer-clients/shared/cloud-chat/bytes";
import { botPictureSourceOf } from "@traycer-clients/shared/host-client/bot-picture-source";
import {
  DISABLED_SLACK,
  ENABLED_SLACK,
  ENABLED_TELEGRAM,
  STAMP,
  TELEGRAM_SETUP_ID,
  storedPicture,
  createServer,
  createTelegramServer,
  opsOf,
  telegramRead,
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

setupDialogChannelsHooks();

/** A bot's own Slack app, which the channels list names as Slack on. */
const OWN_APP: SlackAppState = {
  state: "connected",
  installKey: "22222222-2222-4222-8222-222222222222",
  name: "Triage Bot",
  openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
};

describe("the picture a Save of a changed look sends", () => {
  const MASCOT_FAILED = "Couldn't save Mascot. Save again to retry.";
  const NEVER = new Promise<void>(() => undefined);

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

  /** The dialog with its reads answered. */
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
      await within(dialog).findByText("#general");
    }
    await waitFor(() => {
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });
    return dialog;
  }

  async function pickOtherMascot(
    user: UserEvent,
    dialog: HTMLElement,
  ): Promise<void> {
    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));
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

  /** The Save has landed: nothing is left unsaved, and the window stays. */
  async function landed(): Promise<void> {
    await writesSettled();
    await waitFor(() => {
      expect(saveButton().disabled).toBe(true);
    });
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();
  }

  /** A Profile edit other than the look, so there is something to Save. */
  async function renameBot(
    user: UserEvent,
    dialog: HTMLElement,
  ): Promise<void> {
    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
      target: { value: "Release Bot" },
    });
  }

  it("writes the appearance first, then stages the new look with its source against the version the Save reads and names it under that version", async () => {
    const server = newServer({});
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await landed();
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

  it("stages and names the new look for a bot with its own Slack app", async () => {
    const server = newServer({ slackApp: OWN_APP, bindings: [] });
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await landed();
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(server.state.picture.pictureId).toBe("picture-1");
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

  it("publishes on the next Save, writing the look again, when the host applied it and its answer was lost", async () => {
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
    host.appearanceAnswerLost = false;
    await user.click(saveButton());

    await landed();
    expect(host.appearanceWrites).toBe(2);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toHaveLength(1);
  });

  it("sends no picture when the stored one was drawn from the saved look", async () => {
    dialogState.storedAppearance = savedChatAppearance(BOT_ID, null);
    const server = newServer({
      picture: storedPicture(
        await botPictureSourceOf(dialogState.storedAppearance),
      ),
    });
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await renameBot(user, dialog);
    await user.click(saveButton());

    await landed();
    expect(host.appearanceWrites).toBe(0);
    expect(pictureWrites(server)).toEqual([]);
  });

  it("publishes the saved look, without writing it again, when the stored picture has no source", async () => {
    dialogState.storedAppearance = savedChatAppearance(BOT_ID, null);
    const server = newServer({ picture: storedPicture(null) });
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await renameBot(user, dialog);
    await user.click(saveButton());

    await landed();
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

    await landed();
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
    expect(server.state.picture).toEqual(stored);
  });

  it.each<[string, () => Partial<Server["state"]>]>([
    ["cannot be read", () => ({ pictureFailure: { kind: "unavailable" } })],
    [
      "cannot be uploaded",
      () => ({ pictureStageFailure: { kind: "unavailable" } }),
    ],
    [
      "cannot be named",
      () => ({ pictureUpdateFailure: { kind: "unavailable" } }),
    ],
    ["hangs as it is read", () => ({ pictureGates: [NEVER] })],
    ["hangs as it is uploaded", () => ({ pictureStageGate: NEVER })],
    ["hangs as it is named", () => ({ pictureUpdateGate: NEVER })],
  ])(
    "saves the look, saying nothing, when the picture %s",
    async (_name, failing) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const server = newServer({
        ...failing(),
        channels: [ENABLED_SLACK],
      });
      const user = newUser();
      const dialog = await openReady(server, true);

      await pickOtherMascot(user, dialog);
      await user.click(saveButton());
      await waitFor(() => {
        expect(opsOf(server, "picture.get").length).toBeGreaterThan(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });

      await landed();
      expect(host.appearanceWrites).toBe(1);
      expect(server.state.picture.pictureId).toBeNull();
      expect(within(dialog).queryByRole("alert")).toBeNull();
    },
  );

  it("sends the picture on the next Save, without writing the look again, after one that did not go", async () => {
    dialogState.storedAppearance = pickedAppearance();
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const user = userEvent.setup();
    const dialog = await openReady(server, true);
    expect(opsOf(server, "picture.get")).toEqual([]);

    await renameBot(user, dialog);
    await user.click(saveButton());

    await landed();
    expect(host.appearanceWrites).toBe(0);
    expect(opsOf(server, "picture.stage")).toEqual([await pickedUpload(STAMP)]);
    expect(opsOf(server, "picture.update")).toHaveLength(1);
  });

  /** Slack was shown on, its picture is another look's, and the Save is held. */
  async function heldSave(
    server: Server,
    held: "look" | "upload",
  ): Promise<() => void> {
    const gate = Promise.withResolvers<void>();
    if (held === "look") host.appearanceGate = gate.promise;
    else server.state.pictureStageGate = gate.promise;
    const user = userEvent.setup();
    const dialog = await openReady(server, true);
    await pickOtherMascot(user, dialog);
    await user.click(saveButton());
    await waitFor(() => {
      if (held === "look") expect(host.appearanceWrites).toBe(1);
      else expect(opsOf(server, "picture.stage")).toHaveLength(1);
    });
    return gate.resolve;
  }

  /** The channels read is asked again and settles as `status`. */
  async function readChannelsAgain(status: string): Promise<void> {
    await act(async () => {
      await dialogState.queryClient.invalidateQueries({
        queryKey: ["bot-connector-settings", "channels"],
      });
    });
    await waitFor(() => {
      expect(
        dialogState.queryClient
          .getQueryCache()
          .findAll({ queryKey: ["bot-connector-settings", "channels"] })
          .map((query) => query.state.status),
      ).toEqual([status]);
    });
  }

  it.each([
    ["look", []],
    ["upload", ["picture.stage"]],
  ] as const)(
    "leaves the stored picture when Slack is turned off while the %s is held",
    async (held, writes) => {
      const stored = storedPicture("an-earlier-look");
      const server = newServer({ picture: stored });
      const release = await heldSave(server, held);
      server.state.channels = [DISABLED_SLACK];
      await readChannelsAgain("success");

      release();

      await landed();
      expect(host.appearanceWrites).toBe(1);
      expect(pictureWrites(server)).toEqual(writes);
      expect(server.state.picture).toEqual(stored);
    },
  );

  /** What the server has of a bot whose code nobody has used yet. */
  const TELEGRAM_WAITS = telegramRead({
    kind: "waiting",
    setupId: TELEGRAM_SETUP_ID,
    endsAt: Date.parse("2027-01-01T00:00:00.000Z"),
    startedByMe: true,
    startedByName: "Sam",
  });

  it.each<[string, Partial<Server["state"]>]>([
    ["in Telegram", { channels: [DISABLED_SLACK, ENABLED_TELEGRAM] }],
    [
      "in Telegram, switched off",
      { channels: [DISABLED_SLACK, { ...ENABLED_TELEGRAM, enabled: false }] },
    ],
    [
      "waiting for Telegram",
      { channels: [DISABLED_SLACK], telegram: TELEGRAM_WAITS },
    ],
  ])(
    "stages and names the new look for a bot %s while Slack is off",
    async (_name, init) => {
      const server = newServer({ bindings: [], ...init });
      const user = userEvent.setup();
      const dialog = await openReady(server, true);

      await pickOtherMascot(user, dialog);
      await user.click(saveButton());

      await landed();
      expect(opsOf(server, "picture.stage")).toEqual([
        await pickedUpload(STAMP),
      ]);
      expect(server.state.picture.pictureId).toBe("picture-1");
    },
  );

  it("sends the picture a bot in Telegram never had on its next Save, with Channels never shown", async () => {
    const server = newServer({
      channels: [DISABLED_SLACK, ENABLED_TELEGRAM],
      bindings: [],
    });
    const user = userEvent.setup();
    openWindow(server, OWNER_ID);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });

    await renameBot(user, dialog);
    await user.click(saveButton());

    await landed();
    expect(pictureWrites(server)).toEqual(["picture.stage", "picture.update"]);
    expect(host.appearanceWrites).toBe(0);
    expect(opsOf(server, "telegram.get")).toEqual([]);
  });

  it("sends the picture of a bot that waits for Telegram on its Save, with Channels never shown", async () => {
    const server = newServer({
      channels: [DISABLED_SLACK],
      slackApp: OWN_APP,
      bindings: [],
      telegram: TELEGRAM_WAITS,
    });
    const user = userEvent.setup();
    openWindow(server, OWNER_ID);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(dialogState.queryClient.isFetching()).toBe(0);
    });

    await renameBot(user, dialog);
    expect(opsOf(server, "telegram.get")).toEqual([]);
    await user.click(saveButton());

    await landed();
    expect(pictureWrites(server)).toEqual(["picture.stage", "picture.update"]);
  });

  describe("of a bot whose Telegram only the Save asks about", () => {
    /** Lets `elapsed` milliseconds of the Save's own time pass. */
    async function pass(elapsed: number): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(elapsed);
      });
    }

    function pictureOps(server: Server): string[] {
      return server.requests
        .map((request) => request.op)
        .filter((op) => op.startsWith("picture."));
    }

    /** The Name field is locked while the Save runs. */
    function isSaving(): boolean {
      return screen.getByRole<HTMLInputElement>("textbox", { name: "Name" })
        .disabled;
    }

    /** Presses Save on a new name, with Channels never shown; the clock stands still but for `pass`. */
    async function saveRename(init: Partial<Server["state"]>): Promise<Server> {
      const server = newServer({
        channels: [DISABLED_SLACK],
        slackApp: OWN_APP,
        bindings: [],
        telegram: telegramRead({ kind: "none" }),
        ...init,
      });
      openWindow(server, OWNER_ID);
      const dialog = await screen.findByRole("dialog");
      await waitFor(() => {
        expect(dialogState.queryClient.isFetching()).toBe(0);
      });
      await renameBot(userEvent.setup(), dialog);
      expect(opsOf(server, "telegram.get")).toEqual([]);
      vi.useFakeTimers();
      fireEvent.click(saveButton());
      await pass(100);
      expect(opsOf(server, "telegram.get")).toHaveLength(1);
      return server;
    }

    function expectSaved(): void {
      expect(isSaving()).toBe(false);
      expect(saveButton().disabled).toBe(true);
      expect(screen.queryByRole("alert")).toBeNull();
    }

    it("waits ten seconds for a read that hangs, and sends no picture", async () => {
      const server = await saveRename({ telegramReadGate: NEVER });

      await pass(9_800);
      expect(isSaving()).toBe(true);
      await pass(200);

      expectSaved();
      expect(pictureOps(server)).toEqual([]);
    });

    it.each<[string, Partial<Server["state"]>, string[]]>([
      ["read", { pictureGates: [NEVER] }, ["picture.get"]],
      ["upload", { pictureStageGate: NEVER }, ["picture.get", "picture.stage"]],
    ])(
      "waits ten seconds in all for a slow read and a picture %s that hangs",
      async (_name, hanging, sent) => {
        const digest = vi.spyOn(globalThis.crypto.subtle, "digest");
        onTestFinished(() => digest.mockRestore());
        const gate = Promise.withResolvers<void>();
        const server = await saveRename({
          telegram: TELEGRAM_WAITS,
          telegramReadGate: gate.promise,
          ...hanging,
        });
        await pass(8_900);
        gate.resolve();
        await pass(50);
        // The look is hashed off the fake clock.
        expect(digest).toHaveBeenCalledTimes(1);
        await digest.mock.results[0].value;
        await pass(50);
        expect(pictureOps(server)).toEqual(sent);

        expect(isSaving()).toBe(true);
        await pass(1_000);

        expectSaved();
        expect(pictureOps(server)).toEqual(sent);
      },
    );

    it("asks once, and ends at once when that read fails", async () => {
      const server = await saveRename({
        telegramReadFailure: { kind: "unavailable" },
      });

      expectSaved();
      expect(pictureOps(server)).toEqual([]);
    });
  });

  it("sends no picture while whether Slack is on is not known", async () => {
    const server = newServer({ picture: storedPicture("an-earlier-look") });
    const release = await heldSave(server, "look");
    server.state.channelsFailure = { kind: "unavailable" };
    await readChannelsAgain("error");

    release();

    await landed();
    expect(host.appearanceWrites).toBe(1);
    expect(pictureWrites(server)).toEqual([]);
  });

  it("saves the look, sending no picture, when the server does not serve the picture routes", async () => {
    const server = newServer({});
    const user = userEvent.setup();
    const dialog = await openReady(server, false);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await landed();
    expect(pictureWrites(server)).toEqual([]);
    expect(host.appearanceWrites).toBe(1);
  });

  it("sends no naming when the sign-in moved to another account after the picture was uploaded", async () => {
    const server = newServer({});
    server.state.onPictureStaged = () => {
      server.moveClientIdentity("user-2");
    };
    const user = userEvent.setup();
    const dialog = await openReady(server, true);

    await pickOtherMascot(user, dialog);
    await user.click(saveButton());

    await waitFor(() => {
      expect(opsOf(server, "picture.stage")).toHaveLength(1);
      expect(dialogState.queryClient.isMutating()).toBe(0);
    });
    expect(opsOf(server, "picture.update")).toEqual([]);
  });
});

describe("the picture a bot's own Slack app starts with", () => {
  /** Presses "Add to Slack" for a bot that has no app yet. */
  async function pressConnect(server: Server): Promise<void> {
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, true);
    await user.click(
      await screen.findByRole("button", { name: "Add to Slack" }),
    );
  }

  /** Only a bot in Slack has the row's menu. */
  async function connected(): Promise<void> {
    await screen.findByRole("button", { name: "More for Slack" });
  }

  function appless(init: Partial<Server["state"]>): Server {
    return createServer({
      channels: [DISABLED_SLACK],
      slackApp: { state: "none", refusal: null },
      ...init,
    });
  }

  it("is stored before the app is asked for", async () => {
    const gate = Promise.withResolvers<void>();
    const server = appless({ pictureUpdateGate: gate.promise });

    await pressConnect(server);
    await waitFor(() => {
      expect(opsOf(server, "picture.update")).toHaveLength(1);
    });
    expect(opsOf(server, "picture.stage")).toHaveLength(1);
    expect(opsOf(server, "slack-app.connect")).toEqual([]);
    act(() => gate.resolve());

    await connected();
    expect(opsOf(server, "slack-app.connect")).toHaveLength(1);
  });

  it("does not stop the Connect when the server refuses it", async () => {
    const server = appless({ pictureStageFailure: { kind: "invalid" } });

    await pressConnect(server);

    await connected();
    expect(opsOf(server, "picture.stage")).toHaveLength(1);
    expect(server.state.picture.pictureId).toBeNull();
  });
});

describe("the picture a bot's Telegram bot starts with", () => {
  async function pressTelegram(server: Server): Promise<void> {
    const user = userEvent.setup();
    openDialog(server, OWNER_ID, true);
    await user.click(
      await screen.findByRole("button", { name: "Add to Telegram" }),
    );
  }

  async function codeDrawn(): Promise<void> {
    await screen.findByRole("img", {
      name: "Scan to create your Telegram bot",
    });
  }

  it("is of the recorded look, and stored before the code is asked for", async () => {
    dialogState.storedAppearance = savedChatAppearance(BOT_ID, null);
    const gate = Promise.withResolvers<void>();
    const server = createTelegramServer({ pictureUpdateGate: gate.promise });

    await pressTelegram(server);
    await waitFor(() => {
      expect(opsOf(server, "picture.update")).toHaveLength(1);
    });
    expect(opsOf(server, "telegram.claim")).toEqual([]);
    act(() => gate.resolve());

    await codeDrawn();
    expect(opsOf(server, "telegram.claim")).toHaveLength(1);
    expect(server.state.picture.source).toBe(
      await botPictureSourceOf(dialogState.storedAppearance),
    );
  });

  it("does not stop the code when the server refuses it", async () => {
    const server = createTelegramServer({
      pictureStageFailure: { kind: "invalid" },
    });

    await pressTelegram(server);

    await codeDrawn();
    expect(opsOf(server, "picture.stage")).toHaveLength(1);
    expect(server.state.picture.pictureId).toBeNull();
  });
});
