import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatActiveTurn } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ModelOption } from "@/components/home/data/landing-options";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  createComposerToolbarStore,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import { useModelStandInStore } from "@/stores/composer/model-stand-in-store";
import { ModelStandInNotice } from "../model-stand-in-notice";
import { createComposerPickerStore } from "../picker/composer-picker-store";
import {
  useChatComposerSubmit,
  type ChatComposerSideChatInput,
} from "../use-chat-composer-submit";
import { createPromptTextEditorHandle } from "./composer-prompt-editor-handle-fixtures";

const LABELS = new Map([
  ["claude-opus-5-6", "Opus 5.6"],
  ["claude-sonnet-5", "Sonnet 5"],
]);

vi.mock(
  "@/components/chat/fallback/fallback-identity",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/chat/fallback/fallback-identity")
    >()),
    useFallbackModelLabels: () => (_harnessId: string, model: string) =>
      LABELS.get(model) ?? model,
  }),
);

const HAIKU_TURN: ChatActiveTurn = {
  agentMode: "regular",
  sameTurnSteeringSupported: true,
  turnId: "turn-haiku",
  status: "running",
  harnessId: "claude",
  model: "claude-haiku-5-5",
  profileId: null,
  userMessageId: null,
  startedAt: 0,
  updatedAt: 0,
  reasoningEffort: null,
  serviceTier: null,
};
const CHAT = "chat-stand-in";
const LINE =
  "Opus 5.6 isn't available on this account. This chat uses Sonnet 5.";

function model(slug: string): ModelOption {
  return {
    harnessId: "claude",
    slug,
    label: LABELS.get(slug) ?? slug,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    deprecationNotice: null,
    metadata: {},
  };
}

/** A composer whose person chose Opus 5.6, on an account that lists `slugs`. */
function composerWith(slugs: ReadonlyArray<string>): ComposerToolbarStore {
  const store = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "stand-in",
    values: {
      ultracode: false,
      permission: "supervised",
      selection: {
        harnessId: "claude",
        modelSlug: "claude-opus-5-6",
        profileId: null,
      },
      reasoning: "",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: null,
  });
  store.getState().setCatalog({
    hostId: null,
    harnesses: [
      {
        id: "claude",
        label: "Claude Code",
        enabled: true,
        available: true,
        error: null,
        modes: ["gui", "tui"],
        requiresApiKey: false,
        supportedPermissionModes: ["supervised", "full_access"],
        nativeAutoJudge: false,
        availabilityPending: false,
      },
    ],
    modelsHarnessId: "claude",
    modelsProfileId: null,
    models: slugs.map(model),
    modelsLoaded: true,
    modelsFailed: false,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    keepsUnavailablePick: false,
  });
  return store;
}

function mountSend(args: {
  readonly toolbarStore: ComposerToolbarStore;
  readonly text: string;
  readonly accepted: boolean | Promise<boolean>;
  readonly onSideChat: ((input: ChatComposerSideChatInput) => boolean) | null;
  readonly activeTurn: ChatActiveTurn | null;
}) {
  const { toolbarStore, text, accepted, onSideChat, activeTurn } = args;
  return renderHook(() =>
    useChatComposerSubmit({
      taskId: CHAT,
      sidePrompt: undefined,
      draftAddress: epic1Chat(CHAT),
      draftStored: true,
      textOnly: false,
      editorRef: { current: createPromptTextEditorHandle(text) },
      pickerStore: createComposerPickerStore(),
      toolbarStore,
      activeTurnStatus: activeTurn === null ? null : "running",
      steerCapable: activeTurn !== null,
      steerEnabled: true,
      steerProtocolSupported: true,
      getActiveTurnForSteer: () => activeTurn,
      hasPendingApprovals: false,
      sendDisabled: false,
      sendDisabledHint: null,
      sendNoticeRef: null,
      workspaceBlocked: false,
      imagesUnsupported: false,
      attachmentPreparationPending: false,
      onSubmitMessage: () => accepted,
      onSideChat,
      targetHostId: null,
      queueEditTargetId: null,
      supplyFiles: () => null,
      getDraftBlobBridgeSupported: () => false,
    }),
  ).result;
}

function send(
  toolbarStore: ComposerToolbarStore,
  text: string,
  accepted: boolean | Promise<boolean>,
  onSideChat: ((input: ChatComposerSideChatInput) => boolean) | null,
): void {
  const result = mountSend({
    toolbarStore,
    text,
    accepted,
    onSideChat,
    activeTurn: null,
  });
  act(() => result.current.submitDraft("enter"));
}

function showNotice(toolbarStore: ComposerToolbarStore): void {
  render(
    <ModelStandInNotice
      chatId={CHAT}
      client={null}
      toolbarStore={toolbarStore}
    />,
  );
}

afterEach(() => {
  cleanup();
  useModelStandInStore.setState({ byChatId: {} });
  useComposerDraftStore.setState({ drafts: {} });
});

describe("ModelStandInNotice", () => {
  it("names both models once a message went out on the stand-in, until dismissed", () => {
    const composer = composerWith(["claude-sonnet-5"]);
    showNotice(composer);
    expect(screen.queryByRole("status")).toBeNull();

    send(composer, "hello", true, null);
    expect(screen.getByRole("status").textContent).toBe(LINE);

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("stays dismissed over another send on the same replacement", () => {
    const composer = composerWith(["claude-sonnet-5"]);
    showNotice(composer);
    send(composer, "hello", true, null);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    send(composer, "again", true, null);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("says nothing when the account lists the chosen model", () => {
    const composer = composerWith(["claude-sonnet-5", "claude-opus-5-6"]);
    showNotice(composer);
    send(composer, "hello", true, null);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("waits for a send that is confirmed later, and says nothing for one refused", async () => {
    const composer = composerWith(["claude-sonnet-5"]);
    showNotice(composer);

    const refused = Promise.resolve(false);
    send(composer, "hello", refused, null);
    await act(() => refused);
    expect(screen.queryByRole("status")).toBeNull();

    const confirmed = Promise.resolve(true);
    send(composer, "hello", confirmed, null);
    await act(() => confirmed);
    expect(screen.getByRole("status").textContent).toBe(LINE);
  });

  it("stays over later sends on that model, and goes once another is picked", () => {
    const composer = composerWith(["claude-sonnet-5", "claude-haiku-5-5"]);
    showNotice(composer);
    send(composer, "hello", true, null);

    const pick = (modelSlug: string): void =>
      act(() =>
        composer
          .getState()
          .setSelection({ harnessId: "claude", modelSlug, profileId: null }),
      );
    // The chat's own settings come back naming the model it ran on.
    pick("claude-sonnet-5");
    send(composer, "again", true, null);
    expect(screen.getByRole("status").textContent).toBe(LINE);

    pick("claude-haiku-5-5");
    expect(screen.queryByRole("status")).toBeNull();
    send(composer, "on haiku", true, null);
    pick("claude-sonnet-5");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("names the pick of the press when the composer moved on before the send", () => {
    const composer = composerWith(["claude-sonnet-5", "claude-haiku-5-5"]);
    showNotice(composer);
    const result = mountSend({
      toolbarStore: composer,
      text: "hello",
      accepted: true,
      onSideChat: null,
      activeTurn: HAIKU_TURN,
    });
    act(() => result.current.submitDraft("mod-enter"));
    expect(result.current.steerConflict.open).toBe(true);

    act(() =>
      composer.getState().setSelection({
        harnessId: "claude",
        modelSlug: "claude-sonnet-5",
        profileId: null,
      }),
    );
    act(() => result.current.steerConflict.onRestart());
    expect(screen.getByRole("status").textContent).toBe(LINE);
  });

  it("hands a side question the person's own pick", () => {
    const composer = composerWith(["claude-sonnet-5"]);
    const onSideChat = vi.fn((_input: ChatComposerSideChatInput) => true);
    send(composer, "/btw why?", true, onSideChat);
    expect(onSideChat.mock.calls[0][0]).toMatchObject({
      settings: { model: "claude-sonnet-5" },
      historyOverride: { model: "claude-opus-5-6" },
    });
  });
});
