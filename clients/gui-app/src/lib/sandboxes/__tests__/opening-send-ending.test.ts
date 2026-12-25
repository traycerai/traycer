/**
 * Where an ended start leads, in the browser: the real driver, canvas, opening,
 * held-send and draft stores, and no tile. The test ends the send as the
 * buttons do.
 */
// Load the shared boundary mocks before importing the stores under test.
import {
  SEEDED,
  installLocksAndHydrateComposer,
  mountWithoutTask,
  seed,
} from "@/components/sandboxes/__tests__/pending-sandbox-send-fixture";

import { cleanup } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import * as retirement from "@/lib/drafts/landing-draft-retirement";
import { reportChatTileComposing } from "@/components/chat/composer/composer-composition";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { landingDraftKey, recordMapStorageKey } from "@/lib/persist/keys";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  recoverPendingSandboxSendsAfterTaskLoss,
  returnPendingSandboxSend,
} from "@/lib/sandboxes/pending-sandbox-send";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { readStagedSandbox } from "@/stores/composer/staged-sandbox-store";
import {
  SPEC_A,
  asPane,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  NEW_CONVERSATION_DRAFTS_KEY,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useStoppedSandboxSendReceiptStore } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import {
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  clearOpeningSends,
  holdOpeningText,
  noteOpeningPressed,
  readOpeningSend,
  recordOpeningSend,
  type OpeningChoice,
} from "@/stores/sandboxes/opening-send-store";
import {
  readPendingSandboxSend,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { openingTileOf } from "@/lib/sandboxes/opening-send-start";

const SEND_ID = "send-1";
const CHAT_ID = pendingSandboxSendChatId(SEND_ID);
const INSTANCE_ID = "opening-tile";
const TASK_KEY = newConversationSurfaceKey("epic-1");

const OPENING_TILE: EpicCanvasTileRef = {
  type: "chat-opening",
  id: CHAT_ID,
  instanceId: INSTANCE_ID,
  name: "New chat",
  hostId: UNKNOWN_HOST_PLACEHOLDER,
};

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const BOTH = "fix the login bug\nand then the tests";

function textOf(content: JsonContent | null | undefined): string {
  return content === null || content === undefined
    ? ""
    : extractPlainTextFromComposerJSONContent(content);
}

function newBotText(): string {
  return textOf(
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
      ?.content,
  );
}

function startPageDraft() {
  return useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === pendingSandboxRecoveryDraftId(SEND_ID));
}

function canvasOf(tabId: string): EpicCanvasState {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected the task's canvas");
  return canvas;
}

function tileIds(): readonly string[] {
  return asPane(canvasOf("tab-1").root).tabInstanceIds;
}

function canvas(tiles: ReadonlyArray<EpicCanvasTileRef>): EpicCanvasState {
  return {
    root: pane(
      "pane-1",
      tiles.map((tile) => tile.instanceId),
    ),
    activePaneId: "pane-1",
    tilesByInstanceId: Object.fromEntries(
      tiles.map((tile) => [tile.instanceId, tile]),
    ),
    sizesByGroupId: {},
  };
}

/** The held send of a task whose first message waits, and the app's driver. */
async function hold(
  overrides: Partial<PendingSandboxSend>,
): Promise<PendingSandboxSend> {
  seed({ ...SEEDED, phase: "creating", created: false, send: overrides });
  mountWithoutTask();
  // A window gives a message back only once the send is its own.
  const ownership = holdPendingSandboxSendOwnership(SEND_ID);
  await ownership.ready;
  onTestFinished(() => ownership.release());
  const send = readPendingSandboxSend(SEND_ID);
  if (send === null) throw new Error("the send is not held");
  return send;
}

function press(send: PendingSandboxSend, choice: OpeningChoice | null): void {
  noteOpeningPressed(send, "tab-1", choice);
}

let restoreLocks: () => void = () => undefined;

beforeEach(async () => {
  restoreLocks = await installLocksAndHydrateComposer();
  useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
  useEpicCanvasStore
    .getState()
    .seedEpic("epic-1", { tabId: "tab-1", name: "Sandbox task" }, []);
  useEpicCanvasStore.setState({
    canvasByTabId: { "tab-1": canvas([SPEC_A, OPENING_TILE]) },
  });
  clearOpeningSends();
  recordOpeningSend({
    sendId: SEND_ID,
    epicId: "epic-1",
    instanceId: INSTANCE_ID,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    createdAt: 1_000,
    typed: null,
    selection: null,
  });
  holdOpeningText(CHAT_ID, doc("and then the tests"));
});

afterEach(() => {
  cleanup();
  restoreLocks();
  clearOpeningSends();
  useEpicCanvasStore.setState({ tabsById: {}, canvasByTabId: {} });
});

describe("an ended start whose message goes to the Start page", () => {
  it.each([
    [
      "its task was never confirmed",
      { epicConfirmed: false },
      () => {
        returnPendingSandboxSend(SEND_ID);
      },
    ],
    [
      "its task was deleted",
      {},
      () => recoverPendingSandboxSendsAfterTaskLoss(["epic-1"], "user-1"),
    ],
    [
      "it carries a setup log to fix",
      {
        sandboxSetupFixFile: {
          environmentId: "env-1",
          versionId: "version-1",
          buildId: "build-1",
          nodeId: "node-1",
        },
      },
      () => {
        returnPendingSandboxSend(SEND_ID);
      },
    ],
  ])(
    "takes the typed text along and closes the tile at once: %s",
    async (_name, overrides, end) => {
      await hold(overrides);
      let tilesAsTheSendWent: readonly string[] | null = null;
      // Subscribed after the follower, so it sees what that did in the call.
      const stop = usePendingSandboxSendStore.subscribe(({ sends }) => {
        if (!Object.hasOwn(sends, SEND_ID)) tilesAsTheSendWent ??= tileIds();
      });
      onTestFinished(stop);

      end();

      await expect.poll(() => readOpeningSend(CHAT_ID)).toBeNull();
      expect(tilesAsTheSendWent).toEqual([SPEC_A.instanceId]);
      expect(textOf(startPageDraft()?.content)).toBe(BOTH);
      expect(newBotText()).toBe("");
      expect(startPageDraft()?.sandboxSetupFixFile).toEqual(
        Reflect.get(overrides, "sandboxSetupFixFile"),
      );
    },
  );
});

describe("an ended start whose task already has another New bot draft", () => {
  it("leaves it alone, keeps both texts in a draft and picks nothing", async () => {
    useNewConversationModalStore.getState().setContent("epic-1", doc("mine"));
    press(await hold({}), {
      kind: "shape",
      target: {
        kind: "existing",
        hostId: "sbx-host",
        sandboxId: "sbx-1",
        name: "box",
        configuration: { kind: "personal" },
        verb: "resume",
      },
    });

    useSurfaceHostSelectionStore.setState({ selections: {} });
    useNewConversationModalOpenStore.getState().open({
      epicId: "epic-1",
      tabId: "tab-2",
      placement: null,
      parentId: null,
      hostId: null,
    });
    const dialog = useNewConversationModalOpenStore.getState().request;

    returnPendingSandboxSend(SEND_ID);

    await expect
      .poll(() => readOpeningSend(CHAT_ID)?.ended)
      .toMatchObject({ mount: 1 });
    expect(useNewConversationModalOpenStore.getState().request).toBe(dialog);
    useNewConversationModalOpenStore.getState().close();
    expect(newBotText()).toBe("mine");
    expect(textOf(startPageDraft()?.content)).toBe(BOTH);
    expect(readStagedSandbox(TASK_KEY)).toBeNull();
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({});
  });
});

describe("an ended start whose New bot box another tab took meanwhile", () => {
  it("leaves that text alone, keeps the typed text in a draft, and brings the message back once the box is free", async () => {
    const send = await hold({});
    useSurfaceHostSelectionStore.setState({ selections: {} });
    const locks = installFakeWebLocks();
    onTestFinished(() => locks.restore());
    const release = locks.holdGrants();
    press(send, {
      kind: "shape",
      target: {
        kind: "existing",
        hostId: "sbx-host",
        sandboxId: "sbx-1",
        name: "box",
        configuration: { kind: "personal" },
        verb: "resume",
      },
    });
    returnPendingSandboxSend(SEND_ID);
    const returning =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
    const sibling = JSON.stringify({
      state: {
        draftPatchesByEpicId: {
          "@user-1/epic-1": {
            ...returning,
            draftId: "sibling",
            content: doc("theirs"),
            generation: (returning?.generation ?? 0) + 1,
            revision: (returning?.revision ?? 0) + 1,
            returnedSandbox: undefined,
          },
        },
      },
    });
    const key = recordMapStorageKey(
      recordMapStorageKey(NEW_CONVERSATION_DRAFTS_KEY, "user-1"),
      JSON.stringify(["draftPatchesByEpicId", "@user-1/epic-1"]),
    );
    localStorage.setItem(key, sibling);

    release();

    await expect
      .poll(() => readOpeningSend(CHAT_ID)?.ended)
      .toMatchObject({ mount: 1 });
    expect(localStorage.getItem(key)).toBe(sibling);
    expect(newBotText()).toBe("theirs");
    expect(
      textOf(
        useLandingDraftStore
          .getState()
          .drafts.find(
            ({ id }) =>
              id === pendingSandboxRecoveryDraftId(`${SEND_ID}:typed`),
          )?.content,
      ),
    ).toBe("and then the tests");
    expect(useStoppedSandboxSendReceiptStore.getState().receipts).toEqual({});
    expect(readStagedSandbox(TASK_KEY)).toBeNull();
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({});

    useNewConversationModalStore.getState().clearDraft("epic-1", null);

    await expect.poll(newBotText).toBe("fix the login bug");
  });
});

describe("an ended start on a window that cannot check its drafts", () => {
  it("still gives a send with no opening back in a Start-page draft", async () => {
    await hold({ epicConfirmed: false });
    clearOpeningSends();
    const unreadable = vi
      .spyOn(retirement, "landingDraftAdmission")
      .mockReturnValue("unavailable");
    onTestFinished(() => unreadable.mockRestore());

    returnPendingSandboxSend(SEND_ID);

    expect(readPendingSandboxSend(SEND_ID)).toBeNull();
    expect(
      useLandingDraftStore
        .getState()
        .drafts.map(({ content }) => textOf(content)),
    ).toEqual(["fix the login bug"]);
  });
});

describe("a New bot dialog still open when the tile gets its box", () => {
  it("is mounted again as its own request, without the models it asked for", async () => {
    press(await hold({}), null);
    // A word held in the tile's box keeps the start from ending in it.
    reportChatTileComposing(INSTANCE_ID, true);
    onTestFinished(() => reportChatTileComposing(INSTANCE_ID, false));
    onTestFinished(() => useNewConversationModalOpenStore.getState().close());
    returnPendingSandboxSend(SEND_ID);
    await expect.poll(newBotText).toBe("fix the login bug");
    const opened = {
      epicId: "epic-1",
      tabId: "tab-2",
      placement: { kind: "tab", paneId: "pane-2", index: null },
      parentId: "parent-chat",
      hostId: "named-host",
    } as const;
    useNewConversationModalOpenStore
      .getState()
      .open({ ...opened, modelPickerHarnessId: "codex" });

    reportChatTileComposing(INSTANCE_ID, false);

    await expect.poll(newBotText).toBe(BOTH);
    expect(useNewConversationModalOpenStore.getState().request).toStrictEqual({
      ...opened,
      box: CHAT_ID,
    });
  });
});

describe("typed text whose own Start-page draft storage refuses", () => {
  const typedDraftId = pendingSandboxRecoveryDraftId(`${SEND_ID}:typed`);

  it.each([
    {
      ends: "the record goes with its tile",
      overrides: { epicConfirmed: false },
      newBot: null,
      ended: undefined,
    },
    {
      ends: "the tile draws its box",
      overrides: {},
      newBot: "mine",
      ended: { mount: 1 },
    },
  ])(
    "keeps the row in memory and finishes the ending: $ends",
    async ({ overrides, newBot, ended }) => {
      if (newBot !== null)
        useNewConversationModalStore
          .getState()
          .setContent("epic-1", doc(newBot));
      await hold(overrides);
      // The message's own draft is gone by the time the typed text needs one.
      const drop = usePendingSandboxSendStore.subscribe(({ sends }) => {
        if (Object.hasOwn(sends, SEND_ID)) return;
        useLandingDraftStore
          .getState()
          .deleteDraft(pendingSandboxRecoveryDraftId(SEND_ID));
      });
      onTestFinished(drop);
      let refusals = 0;
      const write = window.localStorage.setItem.bind(window.localStorage);
      const refuse = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation((key, value) => {
          if (
            key.startsWith(landingDraftKey("user-1")) &&
            value.includes("and then the tests")
          ) {
            refusals += 1;
            throw new Error("quota exceeded");
          }
          write(key, value);
        });
      onTestFinished(() => refuse.mockRestore());
      // The suite's setup only logs these, so the case collects its own.
      const unhandled: unknown[] = [];
      const collect = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", collect);
      onTestFinished(() => {
        process.off("unhandledRejection", collect);
      });

      returnPendingSandboxSend(SEND_ID);

      await expect
        .poll(() => {
          const ending = readOpeningSend(CHAT_ID)?.ended;
          return typeof ending === "object" ? ending?.mount : ending;
        })
        .toBe(ended?.mount);
      expect(refusals).toBeGreaterThan(0);
      expect(
        textOf(
          useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === typedDraftId)?.content,
        ),
      ).toBe("and then the tests");
      // Node reports a rejection only once the turn that made it is over.
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    },
  );
});

describe("the tile an ended start leaves", () => {
  async function endPressed(): Promise<void> {
    returnPendingSandboxSend(SEND_ID);
    await expect.poll(newBotText).toBe(BOTH);
  }

  it("opens the New bot dialog in the tab of the press when it was closed", async () => {
    press(await hold({}), null);
    useEpicCanvasStore.setState({
      canvasByTabId: { "tab-1": canvas([SPEC_A]) },
    });

    await endPressed();

    await expect.poll(() => readOpeningSend(CHAT_ID)).toBeNull();
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      epicId: "epic-1",
      tabId: "tab-1",
    });
  });

  it("draws the box where the tile moved to, and the dialog where the press was", async () => {
    press(await hold({}), null);
    useEpicCanvasStore.setState({
      canvasByTabId: {
        "tab-1": canvas([SPEC_A]),
        "tab-2": canvas([OPENING_TILE]),
      },
    });

    await endPressed();

    await expect
      .poll(() => readOpeningSend(CHAT_ID)?.ended)
      .toMatchObject({ request: { tabId: "tab-2" } });
    expect(useNewConversationModalOpenStore.getState().request).toMatchObject({
      tabId: "tab-1",
    });
  });

  it("opens no dialog and picks nothing for an end nobody pressed", async () => {
    await hold({});
    useSurfaceHostSelectionStore.setState({ selections: {} });

    await endPressed();

    await expect
      .poll(() => readOpeningSend(CHAT_ID)?.ended)
      .toMatchObject({ request: { tabId: "tab-1" } });
    expect(useNewConversationModalOpenStore.getState().request).toBeNull();
    expect(readStagedSandbox(TASK_KEY)).toBeNull();
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({});
  });

  it("drops the record when closed, and leaves the draft", async () => {
    await hold({});
    await endPressed();
    await expect
      .poll(() => readOpeningSend(CHAT_ID)?.ended)
      .toMatchObject({ mount: 1 });
    expect(readPendingSandboxSend(SEND_ID)).toBeNull();

    useEpicCanvasStore.setState({
      canvasByTabId: { "tab-1": canvas([SPEC_A]) },
    });

    expect(readOpeningSend(CHAT_ID)).toBeNull();
    expect(newBotText()).toBe(BOTH);
  });
});

describe("typed text kept in a draft of its own for a send with no account chosen", () => {
  it.each([
    { sent: { accountFollowsDefault: true as const }, followsDefault: true },
    { sent: {}, followsDefault: false },
  ])(
    "follows the default account: $followsDefault",
    async ({ sent, followsDefault }) => {
      const send = await hold({ ...sent, epicConfirmed: false });
      // Recorded as the app records it, from the held send.
      clearOpeningSends();
      const tile = { ...openingTileOf(send), name: "New chat" };
      useEpicCanvasStore.setState({
        canvasByTabId: { "tab-1": canvas([SPEC_A, tile]) },
      });
      holdOpeningText(CHAT_ID, doc("and then the tests"));
      // The message's own draft is gone by the time the typed text needs one.
      const drop = usePendingSandboxSendStore.subscribe(({ sends }) => {
        if (Object.hasOwn(sends, SEND_ID)) return;
        useLandingDraftStore
          .getState()
          .deleteDraft(pendingSandboxRecoveryDraftId(SEND_ID));
      });
      onTestFinished(drop);

      returnPendingSandboxSend(SEND_ID);

      await expect.poll(() => readOpeningSend(CHAT_ID)).toBeNull();
      const typed = useLandingDraftStore
        .getState()
        .drafts.find(
          ({ id }) => id === pendingSandboxRecoveryDraftId(`${SEND_ID}:typed`),
        );
      expect(textOf(typed?.content)).toBe("and then the tests");
      expect(typed?.accountFollowsDefault === true).toBe(followsDefault);
    },
  );
});
