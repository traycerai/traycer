import {
  bodySeam,
  BOT,
  CLAUDE_SETTINGS,
  doc,
  endDraftTileCase,
  EPIC,
  HOST,
  locks,
  mountDraftTileRig,
  startDraftTileCase,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  GuiHarnessId,
  HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { untilClockless } from "@/__tests__/until-clockless";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import { harnessRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useAccountLastPickStore } from "@/stores/composer/account-last-pick-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import type { ComposerToolbarStoreState } from "@/stores/composer/composer-toolbar-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  editChatDraft,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

/**
 * The New bot tab while another agent or model is shown in place of the picked
 * one: the agent can't run on the computer, or its list lacks the model.
 */

export const BOT_SETTINGS: ChatRunSettings = {
  ...CLAUDE_SETTINGS,
  harnessId: "codex",
  model: "codex-model",
};

/** A Claude bot whose saved model Claude no longer lists. */
export const RETIRED_MODEL_SETTINGS: ChatRunSettings = {
  ...CLAUDE_SETTINGS,
  model: "claude-retired",
  reasoningEffort: "low",
};

/** What the toolbar shows in place of either bot's settings. */
export const SHOWN_SETTINGS: ChatRunSettings = {
  ...CLAUDE_SETTINGS,
  model: "claude-model",
  reasoningEffort: "low",
};

export const EVERY_SETTING = {
  harnessId: true,
  model: true,
  permissionMode: true,
  reasoningEffort: true,
  serviceTier: true,
  agentMode: true,
  profileId: true,
  ultracode: true,
};

export const NO_SETTING = {
  harnessId: false,
  model: false,
  permissionMode: false,
  reasoningEffort: false,
  serviceTier: false,
  agentMode: false,
  profileId: false,
  ultracode: false,
};

export const CODEX_UNAVAILABLE = [
  harnessRow("claude", {}),
  harnessRow("codex", { available: false }),
];

export function modelsOf(
  harnessId: GuiHarnessId,
): ResponseOfMethod<HostRpcRegistry, "agent.gui.listModels"> {
  return {
    harnessId,
    models: [
      {
        harnessId,
        slug: `${harnessId}-model`,
        label: `${harnessId}-model`,
        description: null,
        contextWindow: null,
        maxOutputTokens: null,
        defaultReasoningEffort: "low",
        supportedReasoningEfforts: ["low", "high"].map((id) => ({
          id,
          label: id,
          description: null,
        })),
        defaultServiceTier: null,
        supportedServiceTiers: [
          { id: "fast", label: "Fast", description: null },
        ],
        metadata: {},
      },
    ],
  };
}

export type HeldModelList = PromiseWithResolvers<
  ResponseOfMethod<HostRpcRegistry, "agent.gui.listModels">
>;

/** The host's answers, with `harnessId`'s model list left to the case. */
export function heldModels(harnessId: GuiHarnessId) {
  const list: HeldModelList =
    Promise.withResolvers<
      ResponseOfMethod<HostRpcRegistry, "agent.gui.listModels">
    >();
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "agent.gui.listModels": (params) =>
      params.harnessId === harnessId
        ? list.promise
        : modelsOf(params.harnessId),
  };
  return { list, handlers };
}

/** A thread of a Codex bot, on a computer that can run only Claude. */
const SWAPPED: MockHandlerMap<HostRpcRegistry> = {
  "epic.getChatRunSettings": () => ({ settings: BOT_SETTINGS }),
  "agent.gui.listHarnesses": () => ({ harnesses: CODEX_UNAVAILABLE }),
  "agent.gui.listModels": (params) => modelsOf(params.harnessId),
  "epic.createChat": (request) => ({
    chatId: request.chatId,
    resolution: "created",
  }),
};

interface Setup {
  readonly isThread: boolean;
  readonly handlers: MockHandlerMap<HostRpcRegistry>;
  readonly prepare: (created: ChatDraft) => void;
}

export function mount(setup: Setup): Promise<MountedTileRig> {
  return mountDraftTileRig({
    thread: setup.isThread
      ? { botChatId: BOT, anchorMessageId: null, anchorAt: null }
      : null,
    remoteHosts: [],
    rows: [],
    handlers: { ...SWAPPED, ...setup.handlers },
    prepareDraft: async (created) => {
      await editChatDraft(created, { content: doc("build it") });
      setup.prepare(created);
    },
  });
}

export function mountThread(
  handlers: MockHandlerMap<HostRpcRegistry>,
): Promise<MountedTileRig> {
  return mount({ isThread: true, handlers, prepare: () => undefined });
}

/** A New bot whose last run used `lastRun`. */
export function mountNewBot(
  lastRun: ChatRunSettings,
  handlers: MockHandlerMap<HostRpcRegistry>,
): Promise<MountedTileRig> {
  return mount({
    isThread: false,
    handlers,
    prepare: () => {
      const runs = useComposerRunSettingsStore.getState();
      runs.setGlobalRunSettings(HOST, lastRun, 1);
      runs.setEpicRunSettings(EPIC, HOST, lastRun, 1);
    },
  });
}

export function composerBody(): ComposerBodyProps {
  if (bodySeam.latestProps === null) throw new Error("no composer yet");
  return bodySeam.latestProps;
}

export function toolbar(): ComposerToolbarStoreState {
  return composerBody().toolbarStore.getState();
}

export function edit(change: (state: ComposerToolbarStoreState) => void): void {
  act(() => {
    change(toolbar());
  });
}

export async function untilShows(harnessId: GuiHarnessId): Promise<void> {
  await untilClockless(
    () =>
      bodySeam.latestProps !== null &&
      toolbar().selection.harnessId === harnessId &&
      toolbar().selectedModel !== null &&
      composerBody().canSubmit,
  );
}

/** A thread of a bot with `botSettings`, once Claude stands in for them. */
export async function mountStandIn(
  botSettings: ChatRunSettings,
): Promise<MountedTileRig> {
  const rig = await mountThread({
    "epic.getChatRunSettings": () => ({ settings: botSettings }),
  });
  // A default's Claude shows before the bot's settings are read.
  await untilShows("claude");
  await untilClockless(
    () => toolbar().values.selection.modelSlug === botSettings.model,
  );
  return rig;
}

/** Claude stands in for Codex, and its model list is not read yet. */
export async function untilAwaitsModels(): Promise<void> {
  await untilClockless(
    () =>
      bodySeam.latestProps !== null &&
      toolbar().selection.harnessId === "claude" &&
      composerBody().workspaceDisabledHint === "Loading models…",
  );
  expect(toolbar().selection.modelSlug).toBe("");
  expect(composerBody().canSubmit).toBe(false);
}

export function creates(rig: MountedTileRig) {
  return rig.messenger.calls.filter(
    (call) => call.method === "epic.createChat",
  );
}

/** Presses Send and returns the one request that creates the chat. */
export async function send(rig: MountedTileRig) {
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await untilClockless(
    () => creates(rig).length > 0 && (locks?.heldNames().length ?? 0) === 0,
  );
  expect(creates(rig)).toHaveLength(1);
  return creates(rig)[0].params;
}

export function expectSettings(
  request: unknown,
  settings: Partial<ChatRunSettings>,
  overrideMask: typeof EVERY_SETTING,
): void {
  expect(request).toHaveProperty("overrideMask", overrideMask);
  expect(request).toHaveProperty("settings", settings);
  expect(request).toHaveProperty("initialMessage.settings", settings);
}

beforeEach(startDraftTileCase);
afterEach(() => {
  endDraftTileCase();
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  useAccountLastPickStore.setState({ pick: null });
  vi.restoreAllMocks();
});

export const STAND_INS = [
  { standIn: "another agent", botSettings: BOT_SETTINGS },
  { standIn: "a listed model", botSettings: RETIRED_MODEL_SETTINGS },
];
