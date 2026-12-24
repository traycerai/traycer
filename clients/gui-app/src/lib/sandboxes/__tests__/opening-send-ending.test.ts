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
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { pendingSandboxRecoveryDraftId } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import { pendingSandboxSendChatId } from "@traycer-clients/shared/sandboxes/pending-sandbox-send-ids";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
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
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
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

    returnPendingSandboxSend(SEND_ID);

    await expect
      .poll(() => readOpeningSend(CHAT_ID)?.ended)
      .toMatchObject({ mount: 1 });
    expect(newBotText()).toBe("mine");
    expect(textOf(startPageDraft()?.content)).toBe(BOTH);
    expect(readStagedSandbox(TASK_KEY)).toBeNull();
    expect(useSurfaceHostSelectionStore.getState().selections).toEqual({});
  });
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
