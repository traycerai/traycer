/**
 * A send refused because Send is off, in the REAL `ChatComposer` with
 * `sendDisabledNotice`: the real editor, toolbar, Send button, tooltip and
 * submit hook. Only host and cloud reads and the surfaces beside the composer
 * are answered.
 */
import {
  installPayers,
  birch,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import {
  NO_QUEUED_MESSAGE_STAGES,
  QueuedMessageStagesContext,
} from "@/components/chat/queued-message-stages";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChatActiveTurn,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { GuiHarnessOption } from "@traycer/protocol/host/index";
import { harnessRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { editorOf, typeInto } from "./composer-editor-dom-support";

const answers = vi.hoisted(() => ({
  accounts: false,
  harnesses: [] as ReadonlyArray<GuiHarnessOption>,
}));

function modelOption(harnessId: string, slug: string) {
  return {
    harnessId,
    slug,
    label: slug,
    description: null,
    isDefault: true,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}

// Stable references: a fresh list per render pushes a new catalog each time.
const MODELS: Readonly<Record<string, { readonly models: unknown[] }>> = {
  traycer: { models: [modelOption("traycer", "claude-sonnet-5.5")] },
};

vi.mock(
  "@/hooks/harnesses/use-gui-harness-catalog",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/harnesses/use-gui-harness-catalog")
    >()),
    useGuiHarnessesQueryForClient: () => ({
      data: { harnesses: answers.harnesses },
    }),
    useGuiHarnessModelsQueryForClient: (
      _client: unknown,
      harnessId: string,
    ) => ({
      data: MODELS[harnessId],
    }),
  }),
);
// These tests isolate Stop and Send. Traycer uses the OpenCode engine,
// so its provider read must also answer before a press can proceed.
vi.mock("@/hooks/providers/use-providers-list-query", async (original) => {
  const listed = {
    data: { providers: [], traycerProfileScope: "personal-and-seats" },
    isFetchedAfterMount: true,
  };
  const answer = { data: { providers: [] }, isFetchedAfterMount: true };
  return {
    ...(await original<
      typeof import("@/hooks/providers/use-providers-list-query")
    >()),
    useProvidersListForClient: () => (answers.accounts ? listed : answer),
  };
});
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => false,
  useHostMethodSchemaVersion: (hostId: string | null, method: string) => {
    if (hostId === null) return null;
    if (method === "epic.create" || method === "epic.createChat")
      return { major: 1, minor: 4 };
    if (method === "epic.updateChatRunSettings") return { major: 1, minor: 3 };
    if (method === "providers.list")
      return { major: 10, minor: answers.accounts ? 26 : 25 };
    return null;
  },
}));
vi.mock("@/components/chat/composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ fileDrops: {} }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock(
  import("@/components/epic-canvas/hooks/use-tab-host-id"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useTabHostId: () => "host-local",
  }),
);
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: () => null,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicTitle: () => null,
}));
vi.mock("@/hooks/composer/use-composer-dictation", () => ({
  useComposerDictation: () => ({
    dictationControl: null,
    dictationPreparing: false,
  }),
}));
vi.mock(
  "@/components/chat/composer/use-profile-rate-limit-switch-prompt",
  () => ({
    useProfileRateLimitSwitchPrompt: () => ({
      kind: "hidden",
      dismiss: () => undefined,
    }),
  }),
);
vi.mock(
  "@/components/chat/fallback/use-settled-routing-card-offers-switch",
  () => ({ useComposerRateLimitAdvisory: () => null }),
);
vi.mock(
  "@/components/chat/composer/use-task-profile-rate-limit-switch",
  () => ({
    useTaskProfileRateLimitSwitch: () => ({
      affectedChatCount: 0,
      switchOtherTaskChats: () => undefined,
    }),
  }),
);
// The toolbar's host reads, and where its permission notice links.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/auto-mode/use-auto-judge-billing", () => ({
  useAutoJudgeBilling: () => null,
}));
vi.mock("@/hooks/settings/use-open-permission-settings", () => ({
  useOpenPermissionSettings: () => () => undefined,
}));

import { ChatComposer } from "@/components/chat/composer/chat-composer";
import { TextOnlyBoxContext } from "@/components/chat/composer/text-only-box-context";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";

const HINT = "Reconnecting to the host.";
const TASK_ID = "chat-send-off";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "traycer",
  model: "claude-sonnet-5.5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const sent = vi.fn(() => true);
let queryClient = new QueryClient();

beforeEach(() => {
  queryClient = new QueryClient();
  answers.accounts = false;
  answers.harnesses = [harnessRow("traycer", {})];
  sent.mockClear();
  vi.spyOn(toast, "info");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useComposerDraftStore.getState().clearDraft(epic1Chat(TASK_ID));
});

interface MountOptions {
  readonly settings?: ChatRunSettings;
  readonly sendOff?: boolean;
  readonly stopAccepted?: boolean;
  readonly remoteStop?: boolean;
  readonly notice: "toast" | "tooltip";
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  readonly textOnly: boolean;
}

function composer(options: MountOptions, sendOff: boolean) {
  return (
    <QueryClientProvider client={queryClient}>
      <QueuedMessageStagesContext
        value={{
          ...NO_QUEUED_MESSAGE_STAGES,
          connectionStatus: "open",
          stop: {
            pendingId:
              options.activeTurnStatus === "stopping" && !options.remoteStop
                ? "local-stop"
                : undefined,
            epoch: 1,
            accepted: (id) =>
              id === "local-stop" && options.stopAccepted === true,
          },
        }}
      >
        <TextOnlyBoxContext value={options.textOnly}>
          <ChatComposer
            taskId={TASK_ID}
            isActive
            sendDisabled={sendOff}
            sendDisabledHint={sendOff ? HINT : null}
            sendDisabledNotice={options.notice}
            mentionRoots={[]}
            runWorkingDirectory={null}
            fallbackToGlobalMentionRoots={false}
            currentEpicId="epic-1"
            viewTabId="tab-1"
            settingsSeed={options.settings ?? SETTINGS}
            fallbackSettingsSeed={null}
            providerFallback={NO_PROVIDER_FALLBACK}
            onSubmitMessage={sent}
            onSideChat={null}
            onSettingsChange={null}
            activeTurnStatus={options.activeTurnStatus}
            steerCapable={false}
            steerProtocolSupported
            autoPermissionModeProtocolSupported={null}
            ultracodeProtocolSupported={false}
            supplyFiles={() => null}
            getDraftBlobBridgeSupported={() => false}
            getActiveTurnForSteer={() => null}
            editingQueueItemId={null}
            onCancelQueueEdit={null}
            hasPendingApprovals={false}
            stopDisabled={false}
            onStopTurn={() => undefined}
            workspaceControls={null}
            workspaceAvailability={{ status: "ready", disabledHint: null }}
            topSpacing="normal"
            topSlot={null}
            restingSandbox={null}
          />
        </TextOnlyBoxContext>
      </QueuedMessageStagesContext>
    </QueryClientProvider>
  );
}

/** The composer with Send off by default, its editor ready and holding typed text. */
async function mountComposer(options: MountOptions): Promise<{
  readonly editor: HTMLElement;
  readonly setState: (
    turn: MountOptions["activeTurnStatus"],
    disabled: boolean,
    stopAccepted: boolean,
  ) => void;
  readonly setSendOff: (sendOff: boolean) => void;
}> {
  const view = render(composer(options, options.sendOff ?? true));
  const editor = await screen.findByTestId("composer-editor");
  await waitFor(() => expect(editorOf(editor).isInitialized).toBe(true));
  typeInto(editor, "hello");
  // Whether focus that reaches Send counts as the keyboard's depends on where
  // it was, and the box takes its own only later.
  act(() => editor.focus());
  return {
    editor,
    setState: (activeTurnStatus, disabled, stopAccepted) =>
      view.rerender(
        composer({ ...options, activeTurnStatus, stopAccepted }, disabled),
      ),
    setSendOff: (disabled) => {
      view.rerender(composer(options, disabled));
    },
  };
}

function send(): HTMLElement {
  return screen.getByRole("button", { name: "Send" });
}

function tooltipText(): string | null {
  return screen.queryByRole("tooltip")?.textContent ?? null;
}

function pressEnter(editor: HTMLElement): void {
  fireEvent.keyDown(editor, { key: "Enter" });
}

/** The live regions that hold the reason, which a screen reader speaks. */
function spokenRegions(): HTMLElement[] {
  return screen
    .getAllByRole("status")
    .filter((region) => region.textContent === HINT);
}

function tap(target: HTMLElement): void {
  const touch = { pointerType: "touch" };
  fireEvent.pointerDown(target, touch);
  act(() => target.focus());
  fireEvent.pointerUp(target, touch);
  fireEvent.click(target, { detail: 1 });
}

/** Send with the wrapper its tooltip opens from. */
function sendWrapper(): Element {
  const wrapper = send().closest("[data-send-off]");
  if (wrapper === null) throw new Error("Send is not off");
  return wrapper;
}

function hoverSend(): void {
  fireEvent.pointerEnter(send(), { pointerType: "mouse" });
  fireEvent.pointerMove(send(), { pointerType: "mouse" });
}

/** The pointer leaves Send and moves on, well clear of its tooltip. */
function leaveSend(): void {
  fireEvent.pointerLeave(sendWrapper(), { pointerType: "mouse" });
  fireEvent.pointerMove(document.body, {
    pointerType: "mouse",
    clientX: 500,
    clientY: 500,
  });
}

/** Enter on a focused button, which clicks it unless the key is refused. */
function pressEnterOnSend(repeat: boolean): void {
  if (fireEvent.keyDown(send(), { key: "Enter", repeat })) {
    fireEvent.click(send(), { detail: 0 });
  }
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("Enter while a turn is stopping", () => {
  const stopping = {
    notice: "tooltip",
    activeTurnStatus: "stopping",
    sendOff: false,
    textOnly: false,
  } as const;

  it("keeps Stopping disabled and the draft intact when another window stopped the turn", async () => {
    const { editor, setState } = await mountComposer({
      ...stopping,
      remoteStop: true,
    });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Stopping" }).hasAttribute("disabled"),
    ).toBe(true);
    pressEnter(editor);
    setState(null, false, false);
    expect(sent).not.toHaveBeenCalled();
    expect(editorOf(editor).getText()).toBe("hello");
    pressEnter(editor);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  });

  it("waits for acceptance and sends the unchanged text once despite a duplicate Enter", async () => {
    const { editor, setState } = await mountComposer(stopping);

    pressEnter(editor);
    fireEvent.keyDown(editor, { key: "Enter", repeat: true });
    expect(sent).not.toHaveBeenCalled();
    expect(editorOf(editor).getText()).toBe("hello");

    setState(null, false, true);
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent).toHaveBeenCalledWith(
      expect.objectContaining({
        contentText: "hello",
        deliveryPolicy: "auto",
      }),
    );
  });

  it("never delivers the press to a still running turn when Stop fails", async () => {
    const { editor, setState } = await mountComposer(stopping);
    pressEnter(editor);
    setState("running", false, false);
    setState(null, false, true);
    expect(sent).not.toHaveBeenCalled();
    expect(editorOf(editor).getText()).toBe("hello");
  });

  it("cancels the deferred Enter when the person edits before idle", async () => {
    const { editor, setState } = await mountComposer(stopping);

    pressEnter(editor);
    typeInto(editor, "!");
    setState(null, false, true);

    expect(sent).not.toHaveBeenCalled();
    expect(editorOf(editor).getText()).toBe("hello!");
  });

  it("keeps the draft when the deferred send is blocked once idle", async () => {
    const { editor, setState } = await mountComposer(stopping);

    pressEnter(editor);
    expect(sent).not.toHaveBeenCalled();
    setState(null, true, true);

    expect(sent).not.toHaveBeenCalled();
    expect(editorOf(editor).getText()).toBe("hello");
  });
});

describe('a send refused while Send is off, with sendDisabledNotice="tooltip"', () => {
  const idle = {
    notice: "tooltip",
    activeTurnStatus: null,
    textOnly: false,
  } as const;

  it("refuses Enter on a lost Traycer seat without clearing the draft or sending on Personal", async () => {
    answers.accounts = true;
    installPayers("host-local", birch);
    const { editor } = await mountComposer({
      ...idle,
      sendOff: false,
      settings: { ...SETTINGS, profileId: "traycer:team:lost-seat" },
    });
    pressEnter(editor);
    expect(tooltipText()).toBe("Choose another account to continue.");
    expect(sent).not.toHaveBeenCalled();
    expect(editorOf(editor).getText()).toBe("hello");
  });

  it("opens Send's tooltip on Enter instead of a toast, and keeps the text", async () => {
    const { editor } = await mountComposer(idle);
    expect(tooltipText()).toBeNull();

    pressEnter(editor);

    expect(tooltipText()).toBe(HINT);
    expect(toast.info).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
    expect(editorOf(editor).getText()).toBe("hello");
  });

  it("closes the tooltip it opened by itself after 4 s", async () => {
    const { editor } = await mountComposer(idle);
    vi.useFakeTimers();
    pressEnter(editor);

    advance(3_999);
    expect(tooltipText()).toBe(HINT);
    advance(1);
    expect(tooltipText()).toBeNull();
  });

  it("times and speaks each further Enter anew", async () => {
    const { editor } = await mountComposer(idle);
    vi.useFakeTimers();
    pressEnter(editor);
    advance(3_900);
    const first = spokenRegions()[0].firstElementChild;

    pressEnter(editor);

    expect(spokenRegions()[0].firstElementChild).not.toBe(first);
    advance(3_999);
    expect(tooltipText()).toBe(HINT);
    advance(1);
    expect(tooltipText()).toBeNull();
  });

  it("keeps the tooltip past 4 s under a pointer that pressed Send, until it leaves", async () => {
    await mountComposer(idle);
    vi.useFakeTimers();
    hoverSend();
    fireEvent.pointerDown(send(), { pointerType: "mouse" });
    fireEvent.pointerUp(send(), { pointerType: "mouse" });
    fireEvent.click(send(), { detail: 1 });

    advance(4_000);

    expect(tooltipText()).toBe(HINT);
    expect(spokenRegions()).toHaveLength(0);
    leaveSend();
    expect(tooltipText()).toBeNull();
  });

  it.each([
    ["the pointer", hoverSend],
    [
      "keyboard focus",
      () => {
        act(() => send().focus());
      },
    ],
  ])(
    "stays open after an ask that %s reached Send during",
    async (_name, reach) => {
      const { editor } = await mountComposer(idle);
      vi.useFakeTimers();
      pressEnter(editor);
      advance(1_000);

      reach();
      advance(3_000);

      expect(spokenRegions()).toHaveLength(0);
      expect(tooltipText()).toBe(HINT);
    },
  );

  it("closes itself again once the pointer and the focus have left Send", async () => {
    const { editor } = await mountComposer(idle);
    vi.useFakeTimers();
    hoverSend();
    leaveSend();
    act(() => send().focus());
    act(() => send().blur());

    pressEnter(editor);
    advance(4_000);

    expect(tooltipText()).toBeNull();
  });

  it("asks once for an Enter held on a focused Send", async () => {
    await mountComposer(idle);
    vi.useFakeTimers();
    act(() => send().focus());
    pressEnterOnSend(false);
    expect(spokenRegions()).toHaveLength(1);

    advance(3_000);
    pressEnterOnSend(true);
    advance(1_000);

    expect(spokenRegions()).toHaveLength(0);
  });

  it("opens again on an Enter soon after Escape closed it", async () => {
    const { editor } = await mountComposer(idle);
    vi.useFakeTimers();
    pressEnter(editor);
    expect(tooltipText()).toBe(HINT);

    fireEvent.keyDown(editor, { key: "Escape" });
    expect(tooltipText()).toBeNull();
    advance(500);
    pressEnter(editor);

    expect(tooltipText()).toBe(HINT);
  });

  it("asks once for a held Enter", async () => {
    const { editor } = await mountComposer(idle);
    vi.useFakeTimers();
    const repeat = (): void => {
      fireEvent.keyDown(editor, { key: "Enter", repeat: true });
    };
    pressEnter(editor);
    expect(tooltipText()).toBe(HINT);

    advance(3_000);
    repeat();
    advance(999);
    expect(tooltipText()).toBe(HINT);
    advance(1);
    expect(tooltipText()).toBeNull();
    repeat();

    expect(tooltipText()).toBeNull();
    expect(toast.info).not.toHaveBeenCalled();
  });

  it("keeps a literal code fence through a repeated Enter and converts it on a fresh Enter", async () => {
    const { editor } = await mountComposer(idle);
    const tiptap = editorOf(editor);
    act(() => {
      tiptap.commands.clearContent();
    });
    typeInto(editor, "```js");
    expect(tiptap.getText()).toBe("```js");

    fireEvent.keyDown(editor, { key: "Enter", repeat: true });

    expect(tiptap.getText()).toBe("```js");
    expect(sent).not.toHaveBeenCalled();

    pressEnter(editor);

    expect(tiptap.getJSON().content.map((node) => node.type)).toEqual([
      "codeBlock",
      "paragraph",
    ]);
    expect(sent).not.toHaveBeenCalled();
  });

  it("ignores a held Enter in a sendable box when the tooltip is disabled, then accepts a fresh press", async () => {
    const { editor, setSendOff } = await mountComposer(idle);
    setSendOff(false);

    fireEvent.keyDown(editor, { key: "Enter", repeat: true });

    expect(sent).not.toHaveBeenCalled();
    expect(editorOf(editor).getText()).toBe("hello");
    pressEnter(editor);

    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent).toHaveBeenCalledWith(
      expect.objectContaining({ contentText: "hello" }),
    );
  });

  it("forgets the tooltip once there is no reason for Send to be off", async () => {
    const { editor, setSendOff } = await mountComposer(idle);
    vi.useFakeTimers();
    pressEnter(editor);
    expect(tooltipText()).toBe(HINT);

    advance(1_000);
    setSendOff(false);
    advance(1_000);
    setSendOff(true);

    expect(tooltipText()).toBeNull();
    expect(spokenRegions()).toHaveLength(0);
  });

  it("opens and speaks on a tap in a box that takes text only", async () => {
    await mountComposer({ ...idle, textOnly: true });
    expect(send().closest("[inert]")).toBeNull();

    tap(send());

    expect(tooltipText()).toBe(HINT);
    const spoken = spokenRegions();
    expect(spoken).toHaveLength(1);
    expect(spoken[0].closest("[inert]")).toBeNull();
  });

  it("gives a screen reader the reason on Send, and speaks it after Enter", async () => {
    const { editor } = await mountComposer(idle);
    const button = screen.getByRole("button", {
      name: "Send",
      description: HINT,
    });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    act(() => button.focus());
    expect(document.activeElement).toBe(button);
    act(() => button.blur());
    expect(tooltipText()).toBeNull();
    const regions = screen.getAllByRole("status");

    pressEnter(editor);

    const spoken = spokenRegions();
    expect(spoken).toHaveLength(1);
    expect(regions).toContain(spoken[0]);
  });

  it.each([
    [
      "hover",
      (button: HTMLElement) => {
        fireEvent.pointerMove(button, { pointerType: "mouse" });
      },
    ],
    [
      "focus",
      (button: HTMLElement) => {
        act(() => button.focus());
      },
    ],
  ])("opens the tooltip on %s without speaking it", async (_name, point) => {
    await mountComposer(idle);
    vi.useFakeTimers();

    point(send());
    advance(500);

    expect(tooltipText()).toBe(HINT);
    expect(spokenRegions()).toHaveLength(0);
  });

  it("opens the tooltip on a touch tap, and it stays open after the click", async () => {
    await mountComposer(idle);
    vi.useFakeTimers();

    tap(send());
    advance(1_000);

    expect(tooltipText()).toBe(HINT);
    expect(sent).not.toHaveBeenCalled();
  });

  // A key or a screen reader presses with no pointerdown, so the tooltip its
  // focus opened is still open when the click reaches it.
  it("keeps the open tooltip through a press from the keyboard, and speaks it", async () => {
    await mountComposer(idle);
    act(() => send().focus());
    expect(tooltipText()).toBe(HINT);

    fireEvent.click(send(), { detail: 0 });

    expect(tooltipText()).toBe(HINT);
    expect(spokenRegions()).toHaveLength(1);
  });

  it("ignores the Enter that ends a composed word", async () => {
    const { editor } = await mountComposer(idle);
    vi.useFakeTimers();

    fireEvent.compositionStart(editor);
    fireEvent.keyDown(editor, {
      key: "Enter",
      isComposing: true,
      keyCode: 229,
    });
    fireEvent.compositionEnd(editor);

    expect(tooltipText()).toBeNull();
    expect(toast.info).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();

    // As WebKit, which jsdom reports, the editor also drops an Enter that
    // follows the end of a composition within 500 ms.
    advance(500);
    pressEnter(editor);
    expect(tooltipText()).toBe(HINT);
  });

  it("says it in a toast while a turn runs, where Stop stands for Send", async () => {
    const { editor } = await mountComposer({
      ...idle,
      activeTurnStatus: "running",
    });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    pressEnter(editor);

    expect(toast.info).toHaveBeenCalledExactlyOnceWith(HINT, expect.anything());
    expect(sent).not.toHaveBeenCalled();
  });
});

describe('a send refused while Send is off, with sendDisabledNotice="toast"', () => {
  const idle = {
    notice: "toast",
    activeTurnStatus: null,
    textOnly: false,
  } as const;

  it("raises the toast on Enter and opens no tooltip", async () => {
    const { editor } = await mountComposer(idle);

    pressEnter(editor);

    expect(toast.info).toHaveBeenCalledExactlyOnceWith(HINT, expect.anything());
    expect(tooltipText()).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("opens nothing on a tap on Send", async () => {
    await mountComposer(idle);
    vi.useFakeTimers();

    tap(send());
    advance(1_000);

    expect(tooltipText()).toBeNull();
    expect(toast.info).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
  });
});
