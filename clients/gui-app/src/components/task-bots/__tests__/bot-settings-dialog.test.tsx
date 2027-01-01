import {
  TASK_ID,
  BOT_ID,
  OWNER_ID,
  SIBLING_ID,
  localHostId as HOST_ID,
  MANIFEST,
  botChat,
  NOT_THEIRS,
  type Scenario,
  type Mounted,
  seedTask,
  mountDialog,
  mountScenario,
  scenarioOf,
} from "./bot-settings-dialog-support";
import {
  PLAIN_LOOK,
  signInFor,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { userEvent } from "@testing-library/user-event";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  opsOf,
  signIn,
  signOut,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  openBotOverSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

describe("a bot's settings dialog, with no Memory field", () => {
  it("draws no Memory label, box or caption", async () => {
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    expect(screen.queryByText(/memory/i)).toBeNull();
    expect(screen.queryByLabelText(/memory/i)).toBeNull();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).queryAllByRole("textbox")).toHaveLength(2);
    expect(within(dialog).getByLabelText("Name").getAttribute("value")).toBe(
      "Release helper",
    );
  });

  it("keeps Profile fields in order and shows the Channels connection on its tab", async () => {
    // Signed in, so the Channels section draws.
    signIn(OWNER_ID);
    onTestFinished(signOut);
    const user = userEvent.setup();
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("tab", { name: "Profile" }));

    // A field's heading is its label, or the caption above its controls.
    const profileHeadings = Array.from(
      dialog.querySelectorAll('label[data-slot="label"], span[id].font-medium'),
    ).map((heading) => heading.textContent.trim());
    expect(profileHeadings).toEqual([
      "Name",
      "Description",
      "Mascot",
      "Skills",
    ]);
    expect(within(dialog).getByLabelText("Name")).toBeTruthy();
    expect(within(dialog).queryByText("Runs on")).toBeNull();

    await user.click(within(dialog).getByRole("tab", { name: "Channels" }));
    const channels = await within(dialog).findByRole("region", {
      name: "Channels",
    });
    expect(
      await within(channels).findByRole("button", { name: "Add to Slack" }),
    ).toBeTruthy();
    expect(within(dialog).queryByText("Runs on")).toBeNull();
  });

  it("lets another bot open after the bot being edited disappears from the loaded list", async () => {
    const mounted = mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    const opening = useBotSettingsDialogStore.getState().target;
    act(() => {
      mounted.store.setState({ snapshotLoaded: false });
      seedTask(
        mounted.store,
        [botChat({ id: SIBLING_ID, title: "Docs helper" })],
        [],
      );
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useBotSettingsDialogStore.getState().target).toBe(opening);

    act(() => mounted.store.setState({ snapshotLoaded: true }));
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    act(() => {
      openBotOverSettings({
        bot: {
          taskId: TASK_ID,
          botChatId: SIBLING_ID,
          botOwnerKey: OWNER_ID,
          title: "Docs helper",
        },
        initialTab: "channels",
        triggersOn: null,
        opener: null,
        releaseAnchor: null,
      });
    });
    expect(useBotSettingsDialogStore.getState().target?.botChatId).toBe(
      SIBLING_ID,
    );
  });

  it("keeps Save off until something changes, with no read to wait on", async () => {
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    const save = screen.getByRole("button", { name: "Save" });
    expect(save.hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });

    expect(save.hasAttribute("disabled")).toBe(false);
  });

  it("keeps the unsaved profile when its pane loses and regains focus", async () => {
    const mounted = mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    const swatch = changeNameAndMascot();
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Triages releases" },
    });
    const swatchName = swatch.getAttribute("aria-label");
    if (swatchName === null) throw new Error("mascot colour has no label");
    mounted.setFocused(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    mounted.setFocused(true);
    await screen.findByRole("dialog");

    expect(screen.getByLabelText("Name")).toHaveProperty(
      "value",
      "Release captain",
    );
    expect(screen.getByLabelText("Description")).toHaveProperty(
      "value",
      "Triages releases",
    );
    expect(
      screen
        .getByRole("button", { name: swatchName })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(false);
    expect(mounted.renames).toEqual([]);
    expect(mounted.descriptions).toEqual([]);
    expect(mounted.appearances).toEqual([]);
  });

  function changeNameAndMascot(): HTMLElement {
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });
    // A colour the bot does not wear now.
    const swatch = screen
      .getAllByRole("button", { name: /^Mascot: / })
      .find((button) => button.getAttribute("aria-pressed") === "false");
    if (swatch === undefined) throw new Error("no other mascot colour");
    fireEvent.click(swatch);
    return swatch;
  }

  function editNameAndMascot(): void {
    changeNameAndMascot();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  }

  it("saves an edited name and mascot: the window stays open once both land, with no run-settings request and no error toast", async () => {
    const mounted = mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");

    editNameAndMascot();

    await expectLanded(mounted);
    expect(mounted.renames).toEqual(["Release captain"]);
    // Every request the host saw, opening included: the host supports the
    // run-settings methods, and none of them was sent.
    expect([...mounted.requested].sort()).toEqual([
      "epic.renameChat",
      "epic.setChatAppearance",
    ]);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    expect(vi.mocked(toast.warning)).not.toHaveBeenCalled();
  });

  it("keeps the picked mascot when the bot moves to a computer without appearance support", async () => {
    const hostId = "newer-computer";
    recordNegotiatedHostManifest(hostId, MANIFEST);
    const mounted = mountScenario(scenarioOf([botChat({ hostId })], {}));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Mascot: Blue" }));
    act(() => {
      recordNegotiatedHostManifest(HOST_ID, {
        "epic.renameChat": MANIFEST["epic.renameChat"],
      });
      seedTask(mounted.store, [botChat({})], []);
    });
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await mounted.writesSettled();

    expect(mounted.renames).toEqual(["Release captain"]);
    expect(mounted.appearances).toEqual([]);
    await screen.findByText("Couldn't save Mascot. Save again to retry.");
    act(() => recordNegotiatedHostManifest(HOST_ID, MANIFEST));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await expectLanded(mounted);
    expect(mounted.appearances).toMatchObject([{ color: "#6aa7f5" }]);
    expect(mounted.renames).toEqual(["Release captain"]);
  });

  it("stays open and says the mascot was not saved when the host does not apply it", async () => {
    const mounted = mountDialog({ mascotWriteLands: false });
    await screen.findByRole("dialog");

    editNameAndMascot();

    expect(
      await screen.findByText("Couldn't save Mascot. Save again to retry."),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(mounted.requested).toContain("epic.setChatAppearance");
  });
});

describe("the assistant task's bot with no saved look", () => {
  const press = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  it.each([
    ["teal after a rename", [], "#4fc3c8"],
    ["a picked colour", ["Mascot: Blue"], "#6aa7f5"],
  ])("saves the plain parts with %s", async (_name, picks, color) => {
    signInFor("assistant-viewer");
    const mounted = mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    expect(
      screen.getAllByRole("button", { name: /^Mascot: /, pressed: true }),
    ).toEqual([screen.getByRole("button", { name: "Mascot: Teal" })]);
    picks.forEach(press);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });
    press("Save");

    await expectLanded(mounted);
    expect(mounted.appearances).toMatchObject([{ ...PLAIN_LOOK, color }]);
  });

  it("has nothing to save after Reset in Customize", async () => {
    signInFor("assistant-viewer");
    mountDialog({ mascotWriteLands: true });
    await screen.findByRole("dialog");
    ["Mascot: Blue", "Customize", "Reset"].forEach(press);

    const save = screen.getByRole("button", { name: "Save", hidden: true });
    expect(save.hasAttribute("disabled")).toBe(true);
  });
});

describe("usage bot edit promotion", () => {
  const usageBot: ConnectorUsageBot = {
    taskId: TASK_ID,
    botOwnerKey: OWNER_ID,
    botChatId: BOT_ID,
    title: "Release helper",
  };

  it("waits for the authoritative chat list before promoting the exact bot", async () => {
    const mounted = mountScenario(
      scenarioOf([botChat({})], {
        usageBot,
        usageChatList: {
          snapshotLoaded: true,
          authoritative: false,
          failed: false,
        },
      }),
    );

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().pendingUsage?.bot).toEqual(
        usageBot,
      );
    });
    expect(useBotSettingsDialogStore.getState().target).toBeNull();

    act(() => mounted.store.setState({ chatRecordListAuthoritative: true }));

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().target).toMatchObject({
        taskId: TASK_ID,
        botOwnerKey: OWNER_ID,
        botChatId: BOT_ID,
        usageTabId: mounted.viewTabId,
      });
    });
    expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    mounted.endSession();
  });

  it("clears a failed chat-list read", async () => {
    const mounted = mountScenario(
      scenarioOf([botChat({})], {
        usageBot,
        usageChatList: {
          snapshotLoaded: true,
          authoritative: false,
          failed: true,
        },
      }),
    );
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    });
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    mounted.endSession();
  });

  it("clears a bot missing from an authoritative chat list", async () => {
    const mounted = mountScenario(
      scenarioOf([botChat({ id: SIBLING_ID, title: "Docs helper" })], {
        usageBot,
        usageChatList: {
          snapshotLoaded: true,
          authoritative: true,
          failed: false,
        },
      }),
    );
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    });
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    mounted.endSession();
  });

  it("retires a pending usage edit when its tab leaves before the chat list loads", async () => {
    const mounted = mountScenario(
      scenarioOf([botChat({})], {
        usageBot,
        usageChatList: {
          snapshotLoaded: false,
          authoritative: false,
          failed: false,
        },
      }),
    );
    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().pendingUsage?.bot).toEqual(
        usageBot,
      );
    });

    act(() => useEpicCanvasStore.getState().closeTab(mounted.viewTabId));

    await waitFor(() => {
      expect(useBotSettingsDialogStore.getState().pendingUsage).toBeNull();
    });
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    mounted.endSession();
  });
});

describe("a bot's Description field", () => {
  const STORED = "Reviews pull requests";

  function mountWith(
    chat: Partial<ChatProjection>,
    rest: Partial<Scenario>,
  ): Mounted {
    return mountScenario(scenarioOf([botChat(chat)], rest));
  }

  const field = (): HTMLTextAreaElement =>
    screen.getByLabelText("Description") as HTMLTextAreaElement;

  it("shows the stored description", async () => {
    mountWith({ description: STORED }, {});
    await screen.findByRole("dialog");

    expect(field().value).toBe(STORED);
    expect(field().disabled).toBe(false);
  });

  it("saves an edit trimmed", async () => {
    const mounted = mountWith({ description: STORED }, {});
    await screen.findByRole("dialog");

    fireEvent.change(field(), { target: { value: "  Triages issues \n" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await expectLanded(mounted);
    expect(mounted.descriptions).toEqual(["Triages issues"]);
  });

  it("saves a cleared field as null", async () => {
    const mounted = mountWith({ description: STORED }, {});
    await screen.findByRole("dialog");

    fireEvent.change(field(), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await expectLanded(mounted);
    expect(mounted.descriptions).toEqual([null]);
  });

  it("sends no description write when the text is unchanged, even with stray spaces", async () => {
    const mounted = mountWith({ description: STORED }, {});
    await screen.findByRole("dialog");

    fireEvent.change(field(), { target: { value: ` ${STORED} ` } });

    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(mounted.requested).not.toContain("epic.setChatDescription");
  });

  it.each([
    {
      why: "the viewer does not own the bot",
      chat: NOT_THEIRS,
      rest: {},
    },
    {
      why: "the host does not support the method",
      chat: {},
      rest: { descriptionSupported: false },
    },
  ])("is disabled when $why", async ({ chat, rest }) => {
    mountWith({ description: STORED, ...chat }, rest);
    await screen.findByRole("dialog");

    expect(field().disabled).toBe(true);
  });

  it("keeps an edited description when the bot moves to an older computer before Save", async () => {
    const hostId = "newer-computer";
    recordNegotiatedHostManifest(hostId, MANIFEST);
    const mounted = mountWith(
      { description: STORED, hostId },
      { descriptionSupported: false },
    );
    await screen.findByRole("dialog");
    expect(field().disabled).toBe(false);
    fireEvent.change(field(), { target: { value: "Triages issues" } });
    act(() => seedTask(mounted.store, [botChat({ description: STORED })], []));
    expect(field().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Release captain" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Couldn't save Description. Save again to retry.");

    expect(mounted.renames).toEqual(["Release captain"]);
    expect(mounted.descriptions).toEqual([]);
    expect(field().value).toBe("Triages issues");
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("stays open and says the description was not saved when the host does not apply it", async () => {
    const mounted = mountWith(
      { description: STORED },
      { descriptionWriteLands: false },
    );
    await screen.findByRole("dialog");

    fireEvent.change(field(), { target: { value: "Triages issues" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText(
        "Couldn't save Description. Save again to retry.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(mounted.descriptions).toEqual(["Triages issues"]);
  });

  it("counts characters from 400 and not below", async () => {
    mountWith({}, {});
    await screen.findByRole("dialog");

    fireEvent.change(field(), { target: { value: "a".repeat(399) } });
    expect(screen.queryByText("399/500")).toBeNull();
    expect(screen.queryByText(/^\d+\/500$/)).toBeNull();

    fireEvent.change(field(), { target: { value: "a".repeat(400) } });
    expect(screen.getByText("400/500")).toBeTruthy();
  });
});

describe("saving a new bot's name", () => {
  const name = "Moss Friend";
  const warning = "Couldn't rename it. Save again to retry.";
  const bot = {
    ...listedChatRecord({
      chatId: BOT_ID,
      ownerUserId: "env_01HZX3K7M8N9P0Q1R2S3T4V5W6",
      originHostId: HOST_ID,
      title: "",
      parentChatId: null,
      docResident: false,
    }),
    chatKind: "bot" as const,
    ownerEpoch: 0,
    publicId: null,
  };
  function push(
    store: Mounted["store"],
    revision: number,
    title: string,
    isTitleEditedByUser: boolean,
  ) {
    const { docResident: _home, evicted: _evicted, ...row } = bot;
    const delta = {
      kind: "upsert" as const,
      epicId: TASK_ID,
      record: { ...row, revision, title, isTitleEditedByUser },
    };
    store.getState().applyChatRecordDeltas([delta]);
    store.getState().applyChatRecordRefDeltas([delta], OWNER_ID);
  }
  function listBot(store: Mounted["store"], row: typeof bot) {
    store.getState().applyChatRecordRefs([row], null, true, OWNER_ID);
    store.getState().applyChatRecords([row], null);
  }
  async function editName() {
    await userEvent
      .setup()
      .click(await screen.findByRole("tab", { name: "Profile" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: name },
    });
  }
  function save() {
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
  }

  it.each([
    { phone: false, first: "creation" },
    { phone: true, first: "stream" },
    { phone: true, first: "creation" },
    { phone: false, first: "stream" },
  ])(
    "sends once before the list when $first arrives first (phone $phone)",
    async ({ phone, first }) => {
      setPhoneLayoutOnly(phone);
      onTestFinished(() => setPhoneLayoutOnly(false));
      signIn(OWNER_ID);
      const mounted = mountScenario(
        scenarioOf([], {
          serve(store) {
            store.getState().applyChatRecords([], null);
            const create = () =>
              store.getState().beginPendingChatCreation({
                chatId: BOT_ID,
                hostId: HOST_ID,
                ownerUserId: OWNER_ID,
                parentChatId: null,
                title: "",
                confirmedHere: true,
              });
            if (first === "creation") create();
            push(store, 1, "", false);
            if (first === "stream") create();
          },
        }),
      );
      await editName();
      expect(screen.getByRole("dialog").hasAttribute("data-bot-editor")).toBe(
        !phone,
      );
      save();
      await mounted.writesSettled();
      expect(mounted.renames).toEqual([name]);
      act(() => push(mounted.store, 2, "Best Closed Terrarium Mosses", false));
      expect(mounted.store.getState().chats.byId[BOT_ID].title).toBe(name);
      act(() => push(mounted.store, 3, name, true));
      expect(screen.queryByText(warning)).toBeNull();
      await expectLanded(mounted);
    },
  );

  async function refusedName() {
    signIn(OWNER_ID);
    const mounted = mountScenario(
      scenarioOf([], {
        serve: (store) => listBot(store, bot),
        refuseRename: (attempt) => attempt === 1,
      }),
    );
    await editName();
    save();
    await screen.findByText(warning);
    await mounted.writesSettled();
    expect(mounted.renames).toEqual([name]);
    return mounted;
  }

  it("clears the failed name as soon as the retry succeeds, even while mention names refresh", async () => {
    const mounted = await refusedName();
    const { connectors } = mounted;
    const reads = () => opsOf(connectors, "mentions.list").length;
    const before = reads();
    const gate = Promise.withResolvers<void>();
    connectors.state.mentionsGate = gate.promise;
    try {
      save();
      await waitFor(() => expect(reads()).toBeGreaterThan(before));
      expect(mounted.renames).toEqual([name, name]);
      expect(screen.queryByText(warning)).toBeNull();
    } finally {
      gate.resolve();
      await mounted.writesSettled();
    }
  });

  it("keeps a newer edit dirty when the host confirms the earlier name", async () => {
    const mounted = await refusedName();
    const field = screen.getByLabelText("Name");
    fireEvent.change(field, { target: { value: "Fern Friend" } });
    act(() => push(mounted.store, 2, name, true));
    expect(screen.queryByText(warning)).toBeNull();
    expect(field).toHaveProperty("value", "Fern Friend");
    save();
    await expectLanded(mounted);
    expect(mounted.renames).toEqual([name, "Fern Friend"]);
  });

  it("keeps only the failed description if the manual title arrives before the rename rejects", async () => {
    signIn(OWNER_ID);
    const mounted = mountScenario(
      scenarioOf([], {
        serve: (store) => listBot(store, bot),
        descriptionWriteLands: false,
        refuseRename: () => {
          push(mounted.store, 2, name, true);
          return true;
        },
      }),
    );
    await editName();
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Moss tips" },
    });
    save();
    await screen.findByText("Couldn't save Description. Save again to retry.");
    expect(screen.queryByText(warning)).toBeNull();
    save();
    await mounted.writesSettled();
    expect(mounted.descriptions).toEqual(["Moss tips", "Moss tips"]);
    expect(mounted.renames).toEqual([name]);
  });

  it("ignores a manual title from another copy", async () => {
    const mounted = await refusedName();
    act(() =>
      listBot(mounted.store, {
        ...bot,
        title: name,
        isTitleEditedByUser: true,
        ownerEpoch: 1,
      }),
    );
    expect(screen.queryByText(warning)).not.toBeNull();
  });

  it("recognizes a saved name after a lost answer only when the host confirms the manual title", async () => {
    const mounted = await refusedName();
    act(() => push(mounted.store, 2, name, false));
    expect(screen.queryByText(warning)).not.toBeNull();
    act(() => push(mounted.store, 3, name, true));
    expect(screen.queryByText(warning)).toBeNull();
    await expectLanded(mounted);
    expect(mounted.renames).toEqual([name]);
  });
});

/** The window stays open with every write landed and nothing left to save. */
async function expectLanded(mounted: Mounted): Promise<void> {
  await mounted.writesSettled();
  await waitFor(() => {
    expect(
      screen.getByRole("button", { name: "Save" }).hasAttribute("disabled"),
    ).toBe(true);
  });
  expect(screen.getByRole("dialog")).toBeTruthy();
}
