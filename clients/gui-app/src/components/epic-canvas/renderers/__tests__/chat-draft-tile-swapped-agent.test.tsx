/**
 * The New bot tab while another agent or model is shown in place of the picked
 * one: the agent can't run on the computer, or its list lacks the model.
 */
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
  USER,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  GuiHarnessId,
  HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { withPool } from "@/hooks/account-settings/__tests__/account-settings-surface";
import { untilClockless } from "@/__tests__/until-clockless";
import type { ComposerBodyProps } from "@/components/home/composer/composer-body";
import {
  harnessRow,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useAccountLastPickStore } from "@/stores/composer/account-last-pick-store";
import { commitSelection } from "@/stores/composer/commit-selection";
import {
  selectEpicRunSettingsEntry,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import type { ComposerToolbarStoreState } from "@/stores/composer/composer-toolbar-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  editChatDraft,
  readChatDraft,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";
import { useModelStandInStore } from "@/stores/composer/model-stand-in-store";

const BOT_SETTINGS: ChatRunSettings = {
  ...CLAUDE_SETTINGS,
  harnessId: "codex",
  model: "codex-model",
};

/** A Claude bot whose saved model Claude no longer lists. */
const RETIRED_MODEL_SETTINGS: ChatRunSettings = {
  ...CLAUDE_SETTINGS,
  model: "claude-retired",
  reasoningEffort: "low",
};

/** What the toolbar shows in place of either bot's settings. */
const SHOWN_SETTINGS: ChatRunSettings = {
  ...CLAUDE_SETTINGS,
  model: "claude-model",
  reasoningEffort: "low",
};

const EVERY_SETTING = {
  harnessId: true,
  model: true,
  permissionMode: true,
  reasoningEffort: true,
  serviceTier: true,
  agentMode: true,
  profileId: true,
  ultracode: true,
};

const NO_SETTING = {
  harnessId: false,
  model: false,
  permissionMode: false,
  reasoningEffort: false,
  serviceTier: false,
  agentMode: false,
  profileId: false,
  ultracode: false,
};

const CODEX_UNAVAILABLE = [
  harnessRow("claude", {}),
  harnessRow("codex", { available: false }),
];

function modelsOf(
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

type HeldModelList = PromiseWithResolvers<
  ResponseOfMethod<HostRpcRegistry, "agent.gui.listModels">
>;

/** The host's answers, with `harnessId`'s model list left to the case. */
function heldModels(harnessId: GuiHarnessId) {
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

function mount(setup: Setup): Promise<MountedTileRig> {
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

function mountThread(
  handlers: MockHandlerMap<HostRpcRegistry>,
): Promise<MountedTileRig> {
  return mount({ isThread: true, handlers, prepare: () => undefined });
}

/** A New bot whose last run used `lastRun`. */
function mountNewBot(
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

function composerBody(): ComposerBodyProps {
  if (bodySeam.latestProps === null) throw new Error("no composer yet");
  return bodySeam.latestProps;
}

function toolbar(): ComposerToolbarStoreState {
  return composerBody().toolbarStore.getState();
}

function edit(change: (state: ComposerToolbarStoreState) => void): void {
  act(() => {
    change(toolbar());
  });
}

async function untilShows(harnessId: GuiHarnessId): Promise<void> {
  await untilClockless(
    () =>
      bodySeam.latestProps !== null &&
      toolbar().selection.harnessId === harnessId &&
      toolbar().selectedModel !== null &&
      composerBody().canSubmit,
  );
}

/** A thread of a bot with `botSettings`, once Claude stands in for them. */
async function mountStandIn(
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
async function untilAwaitsModels(): Promise<void> {
  await untilClockless(
    () =>
      bodySeam.latestProps !== null &&
      toolbar().selection.harnessId === "claude" &&
      composerBody().workspaceDisabledHint === "Loading models…",
  );
  expect(toolbar().selection.modelSlug).toBe("");
  expect(composerBody().canSubmit).toBe(false);
}

function creates(rig: MountedTileRig) {
  return rig.messenger.calls.filter(
    (call) => call.method === "epic.createChat",
  );
}

/** Presses Send and returns the one request that creates the chat. */
async function send(rig: MountedTileRig) {
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await untilClockless(
    () => creates(rig).length > 0 && (locks?.heldNames().length ?? 0) === 0,
  );
  expect(creates(rig)).toHaveLength(1);
  return creates(rig)[0].params;
}

function expectSettings(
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

const STAND_INS = [
  { standIn: "another agent", botSettings: BOT_SETTINGS },
  { standIn: "a listed model", botSettings: RETIRED_MODEL_SETTINGS },
];

describe("ChatDraftTile thread with another agent or model shown in place of the bot's", () => {
  it.each<{
    readonly name: string;
    readonly botSettings: ChatRunSettings;
    readonly change: (state: ComposerToolbarStoreState) => void;
    readonly changed: Partial<ChatRunSettings>;
  }>([
    {
      name: "effort",
      botSettings: BOT_SETTINGS,
      change: (state) => state.setReasoning("high"),
      changed: { reasoningEffort: "high" },
    },
    {
      name: "permissions",
      botSettings: BOT_SETTINGS,
      change: (state) => state.setPermission("full_access"),
      changed: { permissionMode: "full_access" },
    },
    {
      name: "speed",
      botSettings: BOT_SETTINGS,
      change: (state) => state.setServiceTier("fast"),
      changed: { serviceTier: "fast" },
    },
    {
      name: "effort under a retired model",
      botSettings: RETIRED_MODEL_SETTINGS,
      change: (state) => state.setReasoning("high"),
      changed: { reasoningEffort: "high" },
    },
  ])(
    "keeps Send on after a change of $name, and starts the chat on what is shown",
    async ({ botSettings, change, changed }) => {
      const rig = await mountStandIn(botSettings);

      edit(change);

      expect(composerBody().canSubmit).toBe(true);
      expectSettings(
        await send(rig),
        { ...SHOWN_SETTINGS, ...changed },
        EVERY_SETTING,
      );
    },
  );

  it.each(STAND_INS)(
    "names every setting shown in place of $standIn when nothing was changed",
    async ({ botSettings }) => {
      const rig = await mountStandIn(botSettings);

      expectSettings(await send(rig), SHOWN_SETTINGS, EVERY_SETTING);
    },
  );

  it("notes the model a retired one was replaced with", async () => {
    const rig = await mountStandIn(RETIRED_MODEL_SETTINGS);
    await send(rig);
    await untilClockless(() =>
      Object.hasOwn(useModelStandInStore.getState().byChatId, rig.draft.chatId),
    );
    expect(
      useModelStandInStore.getState().byChatId[rig.draft.chatId],
    ).toMatchObject({
      chosenModel: RETIRED_MODEL_SETTINGS.model,
      usedModel: SHOWN_SETTINGS.model,
    });
  });

  it.each(STAND_INS)(
    "leaves the draft and the bot as they were after a send in place of $standIn",
    async ({ botSettings }) => {
      const rig = await mountStandIn(botSettings);
      edit((state) => state.setReasoning("high"));
      await untilClockless(
        () =>
          useChatDrafts.getState().get(rig.draft.id)?.overrides
            .reasoningEffort === "high",
      );
      const before = await readChatDraft(USER, rig.draft.id);
      if (before === undefined) throw new Error("no stored draft");

      await send(rig);

      const after = await readChatDraft(USER, rig.draft.id);
      expect(after?.submission).not.toBeNull();
      expect(after?.settings).toEqual(before.settings);
      expect(after?.overrides).toEqual(before.overrides);
      expect(after?.overrideMask).toEqual(before.overrideMask);
      expect(
        rig.messenger.calls.filter(
          (call) => call.method === "epic.updateChatRunSettings",
        ),
      ).toHaveLength(0);
    },
  );

  it("stores an effort picked there on the bot's own agent and model", async () => {
    const { draft } = await mountThread({});
    await untilShows("claude");

    edit((state) => state.setReasoning("high"));
    await untilClockless(
      () =>
        useChatDrafts.getState().get(draft.id)?.overrides.reasoningEffort ===
        "high",
    );

    const stored = await readChatDraft(USER, draft.id);
    expect(stored?.settings).toMatchObject({
      harnessId: "codex",
      model: "codex-model",
      reasoningEffort: "high",
    });
    expect(stored?.overrides).toEqual({ reasoningEffort: "high" });
  });

  it("names only the change once the bot's agent can run again", async () => {
    let harnesses = CODEX_UNAVAILABLE;
    const rig = await mountThread({
      "agent.gui.listHarnesses": () => ({ harnesses }),
    });
    await untilShows("claude");
    edit((state) => state.setReasoning("high"));

    harnesses = [harnessRow("claude", {}), harnessRow("codex", {})];
    await act(() => rig.queryClient.invalidateQueries());
    await untilShows("codex");

    expectSettings(
      await send(rig),
      { reasoningEffort: "high" },
      { ...NO_SETTING, reasoningEffort: true },
    );
  });

  it.each([
    { list: "has answered", handlers: {} },
    { list: "never answers", handlers: heldModels("claude").handlers },
  ])(
    "names no setting while the bot's settings are unread, though the default agent is swapped and its model list $list",
    async ({ handlers }) => {
      const rig = await mount({
        isThread: true,
        handlers: {
          ...handlers,
          "epic.getChatRunSettings": () => new Promise<never>(() => undefined),
        },
        prepare: () => {
          useSettingsStore.setState({
            defaultSelection: {
              harnessId: "codex",
              modelSlug: "",
              profileId: null,
            },
          });
        },
      });
      await untilClockless(
        () =>
          bodySeam.latestProps !== null &&
          toolbar().selection.harnessId === "claude" &&
          composerBody().canSubmit,
      );
      expect(composerBody().settingsPending).toBe(true);
      expect(composerBody().workspaceDisabledHint).toBeNull();

      const request = await send(rig);

      expect(request).not.toHaveProperty("settings");
      expect(request).not.toHaveProperty("initialMessage.settings");
      expect(request).toHaveProperty("overrideMask", NO_SETTING);
    },
  );

  it("holds Send while the bot's agent downloads, after a change too", async () => {
    const downloading: ProviderCliState = providerRow("codex", {
      status: "downloading",
      percent: 40,
    });
    await mountThread({
      "providers.list": () => ({ providers: [downloading], native: null }),
    });
    await untilClockless(
      () =>
        bodySeam.latestProps !== null &&
        toolbar().selection.harnessId === "codex" &&
        toolbar().selectedModel !== null &&
        (composerBody().workspaceDisabledHint?.startsWith("Preparing") ??
          false),
    );

    edit((state) => state.setReasoning("high"));

    expect(toolbar().selection.harnessId).toBe("codex");
    expect(composerBody().canSubmit).toBe(false);
    expect(composerBody().workspaceDisabledHint).toMatch(/^Preparing/);
  });

  it("holds Send after a switch to another agent until its models are read", async () => {
    const { list, handlers } = heldModels("codex");
    await mountThread({
      ...handlers,
      "epic.getChatRunSettings": () => ({ settings: SHOWN_SETTINGS }),
      "agent.gui.listHarnesses": () => ({
        harnesses: [harnessRow("claude", {}), harnessRow("codex", {})],
      }),
    });
    await untilShows("claude");

    act(() => {
      commitSelection(
        composerBody().toolbarStore,
        "codex",
        "codex-model",
        null,
      );
    });
    expect(composerBody().canSubmit).toBe(false);

    act(() => list.resolve(modelsOf("codex")));
    await untilShows("codex");
  });
});

describe("ChatDraftTile New bot with another agent or model shown", () => {
  it("runs the agent shown with the change, and remembers the person's own", async () => {
    const rig = await mountNewBot(BOT_SETTINGS, {});
    await untilShows("claude");

    edit((state) => state.setReasoning("high"));

    expect(composerBody().canSubmit).toBe(true);
    const request = await send(rig);
    const sent = { ...SHOWN_SETTINGS, reasoningEffort: "high" };
    expect(request).toHaveProperty("settings", sent);
    expect(request).toHaveProperty("initialMessage.settings", sent);
    const runs = useComposerRunSettingsStore.getState();
    const own = { harnessId: "codex", model: "codex-model" };
    expect(runs.getGlobalRunSettings(HOST)).toMatchObject(own);
    expect(
      selectEpicRunSettingsEntry(runs, EPIC, HOST)?.settings,
    ).toMatchObject(own);
  });

  it.each([
    ["the person's own model, once", SHOWN_SETTINGS, false, "claude-model"],
    ["the same, after a reload between", SHOWN_SETTINGS, true, "claude-model"],
    ["nothing for a model that stood in", BOT_SETTINGS, false, null],
  ])(
    "notes, when a refused message is accepted on a second try, %s",
    async (_name, lastRun, reload, noted) => {
      let refused = false;
      const rig = await mountNewBot(lastRun, {
        "epic.createChat": (request) => {
          if (!refused) {
            refused = true;
            throw new Error("refused");
          }
          return { chatId: request.chatId, resolution: "created" };
        },
      });
      await untilShows("claude");
      withPool(true);
      await send(rig);
      expect(useAccountLastPickStore.getState().pick).toBeNull();
      if (reload) act(() => rig.reload());

      await untilClockless(
        () => screen.queryByRole("button", { name: "Retry" }) !== null,
      );
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await untilClockless(
        () =>
          creates(rig).length === 2 && (locks?.heldNames().length ?? 0) === 0,
      );

      expect(useAccountLastPickStore.getState().pick?.model ?? null).toBe(
        noted,
      );
    },
  );

  it.each([
    {
      name: "notes no account pick when another agent ran in place of the person's",
      lastRun: BOT_SETTINGS,
      noted: null,
    },
    {
      name: "notes the person's own agent and model as the account pick",
      lastRun: SHOWN_SETTINGS,
      noted: {
        harnessId: "claude",
        model: "claude-model",
        reasoningEffort: "low",
        serviceTier: null,
      },
    },
  ])("$name", async ({ lastRun, noted }) => {
    const rig = await mountNewBot(lastRun, {});
    await untilShows("claude");
    withPool(true);
    await send(rig);

    expect(useAccountLastPickStore.getState().pick).toEqual(noted);
  });

  it("sends the model shown when the saved one is no longer listed", async () => {
    const rig = await mountNewBot(
      { ...SHOWN_SETTINGS, model: "claude-retired" },
      {},
    );
    await untilShows("claude");

    edit((state) => state.setReasoning("high"));

    expect(composerBody().canSubmit).toBe(true);
    expect(await send(rig)).toHaveProperty("settings", {
      ...SHOWN_SETTINGS,
      reasoningEffort: "high",
    });
  });

  it("shows no loading reason on a message that already went out", async () => {
    let listAnswers = true;
    const rig = await mountNewBot(BOT_SETTINGS, {
      "agent.gui.listModels": (params) =>
        listAnswers
          ? modelsOf(params.harnessId)
          : new Promise<never>(() => undefined),
      "epic.createChat": () => {
        throw new Error("lost");
      },
    });
    await untilShows("claude");
    await send(rig);
    expect(
      (await readChatDraft(USER, rig.draft.id))?.submission,
    ).not.toBeNull();

    listAnswers = false;
    act(() => rig.reload());
    await untilClockless(
      () =>
        bodySeam.latestProps !== null &&
        toolbar().selection.harnessId === "claude",
    );

    expect(toolbar().selection.modelSlug).toBe("");
    expect(composerBody().workspaceDisabledHint).toBeNull();
  });
});

/** The two drafts Claude stands in on, and what each asks for without a model. */
const THREAD_DRAFT = {
  draft: "thread",
  open: mountThread,
  asks: "Choose a model before sending.",
};
const NEW_BOT_DRAFT = {
  draft: "New bot",
  open: (handlers: MockHandlerMap<HostRpcRegistry>) =>
    mountNewBot(BOT_SETTINGS, handlers),
  asks: "Check the model and task folders before sending.",
};

describe("ChatDraftTile Send while the model list of the agent shown is read", () => {
  it.each([THREAD_DRAFT, NEW_BOT_DRAFT])(
    "turns Send on by itself on a $draft once the list answers, and starts the chat on what is shown",
    async ({ open }) => {
      const { list, handlers } = heldModels("claude");
      const rig = await open(handlers);
      await untilAwaitsModels();

      act(() => list.resolve(modelsOf("claude")));
      await untilShows("claude");

      expect(composerBody().workspaceDisabledHint).toBeNull();
      const request = await send(rig);
      expect(request).toHaveProperty("settings", SHOWN_SETTINGS);
      expect(request).toHaveProperty("initialMessage.settings", SHOWN_SETTINGS);
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  const failed = {
    outcome: "fails",
    end: (list: HeldModelList) => list.reject(new Error("no models")),
  };
  const empty = {
    outcome: "answers without models",
    end: (list: HeldModelList) =>
      list.resolve({ harnessId: "claude", models: [] }),
  };
  const unchanged = { after: "nothing changed", change: () => undefined };
  const effortChanged = {
    after: "a change of effort",
    change: () => edit((state) => state.setReasoning("high")),
  };

  it.each([
    { ...THREAD_DRAFT, ...failed, ...unchanged },
    { ...THREAD_DRAFT, ...empty, ...effortChanged },
    { ...NEW_BOT_DRAFT, ...failed, ...effortChanged },
    { ...NEW_BOT_DRAFT, ...empty, ...unchanged },
  ])(
    "asks for a model on a $draft once its list $outcome, after $after, and keeps the text",
    async ({ open, asks, end, change }) => {
      const { list, handlers } = heldModels("claude");
      const rig = await open(handlers);
      await untilAwaitsModels();
      change();
      expect(composerBody().canSubmit).toBe(false);

      act(() => end(list));
      await untilClockless(() => composerBody().canSubmit);
      expect(composerBody().workspaceDisabledHint).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Send" }));

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain(asks);
      await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
      expect(creates(rig)).toHaveLength(0);
      const box: unknown = JSON.parse(
        screen.getByTestId("draft-box").textContent,
      );
      expect(box).toEqual(doc("build it"));
    },
  );
});
