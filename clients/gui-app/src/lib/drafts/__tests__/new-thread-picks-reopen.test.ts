/**
 * A New thread's local setting picks outlive closing its tab. The toolbar is
 * the real store driven through its real setters; the picks are recorded in
 * the device's own chat-draft custody, the tab is closed, the row is reopened
 * from the Drafts list, and the first Send's request is read at the computer.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHAT_SETTINGS_OVERRIDE_MASK_KEYS } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  HarnessOption,
  ModelOption,
  ProviderId,
} from "@/components/home/data/landing-options";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { commitSelection } from "@/stores/composer/commit-selection";
import {
  createComposerToolbarStore,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";
import {
  BOT,
  FakeComputer,
  HOST,
  device,
  doc,
  until,
  type Device,
  type PressTarget,
} from "./new-bot-sync-rig";

const NEW_THREAD: PressTarget = {
  thread: { botChatId: BOT, anchorMessageId: null, anchorAt: null },
  fork: null,
};

function model(slug: string): ModelOption {
  return {
    harnessId: "claude" satisfies ProviderId,
    slug,
    label: slug,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: { ultracodeOffered: false },
  };
}

const CLAUDE: HarnessOption = {
  id: "claude",
  label: "claude",
  enabled: true,
  available: true,
  error: null,
  modes: ["gui", "tui"],
  requiresApiKey: false,
  supportedPermissionModes: ["supervised", "full_access"],
  nativeAutoJudge: false,
  availabilityPending: false,
};

/** The tile's toolbar: every explicit pick is recorded in the device's custody of the draft. */
function toolbarRecordingInto(
  on: Device,
  draft: ChatDraft,
  recorded: Promise<void>[],
): ComposerToolbarStore {
  const toolbar = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "thread-pick-reopen",
    values: {
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet",
        profileId: null,
      },
      reasoning: "",
      serviceTier: "",
      ultracode: false,
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: HOST,
  });
  toolbar.getState().setCatalog({
    hostId: HOST,
    harnesses: [CLAUDE],
    modelsHarnessId: "claude",
    modelsProfileId: null,
    models: [model("claude-sonnet"), model("claude-opus")],
    modelsLoaded: true,
    modelsFailed: false,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    keepsUnavailablePick: false,
  });
  toolbar.setState({
    onExplicitPick: (pick) => {
      recorded.push(
        on.store.recordDraftPick(
          draft,
          pick,
          buildChatRunSettings(toolbar.getState()),
        ),
      );
    },
  });
  return toolbar;
}

/** The tab layer the Drafts list navigates through, ready as it is once the app has hydrated it. */
async function installTabNavigation(): Promise<void> {
  const { useTabsStore } = await import("@/stores/tabs/store");
  const { __resetTabNavigationControllerForTesting } =
    await import("@/lib/tab-navigation");
  const { __resetTabSyncCoordinatorForTesting, installTabSyncCoordinator } =
    await import("@/lib/tab-sync/tab-sync-coordinator");
  useTabsStore.setState({
    version: 2,
    items: [],
    activeItemId: null,
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  __resetTabSyncCoordinatorForTesting();
  __resetTabNavigationControllerForTesting();
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
}

/** Whether the device's canvas holds a tab for the draft of `chatId`. */
function tabOpenFor(on: Device, chatId: string): boolean {
  return Object.values(
    on.canvas.useEpicCanvasStore.getState().canvasByTabId,
  ).some((canvas) =>
    Object.values(canvas?.tilesByInstanceId ?? {}).some(
      (tile) =>
        tile?.type === "chat-draft" && tile.id === `chat-draft:${chatId}`,
    ),
  );
}

/** Settles once the reopening has put the draft's tab in the canvas. */
function tabOpened(on: Device, chatId: string): Promise<void> {
  if (tabOpenFor(on, chatId)) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const unsubscribe = on.canvas.useEpicCanvasStore.subscribe(() => {
      if (!tabOpenFor(on, chatId)) return;
      unsubscribe();
      resolve();
    });
  });
}

/** Opens the row for `chatId` as its tab, the way the Drafts list does. */
async function openRow(on: Device, chatId: string): Promise<ChatDraft> {
  const row = on.listed().find((r) => r.kind === "chat" && r.chatId === chatId);
  if (row?.kind !== "chat") throw new Error("the row is not listed here");
  if (row.opening === null) throw new Error("the row has no opening to reopen");
  // Closing the tab kept the draft's custody; only the reopening opens a tab.
  expect(on.store.useChatDrafts.getState().has(`chat-draft:${chatId}`)).toBe(
    true,
  );
  expect(tabOpenFor(on, chatId)).toBe(false);
  const reopened = tabOpened(on, chatId);
  on.actions.openOpeningDraftRow(() => Promise.resolve(), {
    accountId: row.accountId,
    chatId: row.chatId,
    epicId: row.epicId,
    epicTitle: row.epicTitle,
    chatTitle: row.chatTitle,
    ownerHostId: row.ownerHostId,
    opening: row.opening,
  });
  await reopened;
  const opened = on.store.useChatDrafts.getState().get(`chat-draft:${chatId}`);
  if (opened === undefined)
    throw new Error("the tab's draft is not in custody");
  await on.mount(opened);
  return opened;
}

let computer: FakeComputer;

beforeEach(() => {
  computer = new FakeComputer();
});

afterEach(() => {
  localStorage.clear();
});

describe("a New thread's picks across closing its tab", () => {
  it("are still sent, with their override mask, after the row is reopened from Drafts", async () => {
    const on = await device(computer);
    await installTabNavigation();
    const draft = await on.press(NEW_THREAD);
    const recorded: Promise<void>[] = [];
    const toolbar = toolbarRecordingInto(on, draft, recorded);

    commitSelection(toolbar, "claude", "claude-opus", null);
    toolbar.getState().setPermission("full_access");
    await Promise.all(recorded);
    on.type(draft, "ask with my picks");
    await on.settle();
    await until(() => on.listed().length === 1);

    const picked = await on.custody(draft);
    expect(picked?.overrides).toMatchObject({
      model: "claude-opus",
      permissionMode: "full_access",
    });
    expect(picked?.overrideMask).toMatchObject({
      model: true,
      permissionMode: true,
    });

    await on.unmount(draft);

    expect(on.listed()).toHaveLength(1);
    const reopened = await openRow(on, draft.chatId);
    expect(reopened.messageId).toBe(draft.messageId);
    await on.sendNow(reopened);

    expect(computer.created).toHaveLength(1);
    const request = computer.created[0];
    const masked = CHAT_SETTINGS_OVERRIDE_MASK_KEYS.filter(
      (key) => request.overrideMask?.[key] === true,
    );
    expect(masked).toEqual(expect.arrayContaining(["model", "permissionMode"]));
    expect(masked).not.toContain("harnessId");
    expect(masked).not.toContain("profileId");
    expect(request.initialMessage?.content).toEqual(doc("ask with my picks"));
    expect(request.initialMessage?.settings).toMatchObject({
      model: "claude-opus",
      permissionMode: "full_access",
    });
  });
});
