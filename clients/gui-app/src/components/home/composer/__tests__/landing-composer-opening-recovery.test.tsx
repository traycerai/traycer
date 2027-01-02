import { Editor } from "@tiptap/core";
import { buildComposerExtensions } from "@/components/chat/composer/editor/editor-config";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  recordStartPageOpening,
  changeStartPageOpening,
  useOpeningSendStore,
} from "@/stores/sandboxes/opening-send-store";
import { setWebApp } from "@/lib/mobile-app";
import { act, fireEvent, screen } from "@testing-library/react";
import { it, expect, vi, onTestFinished } from "vitest";
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
import {
  useInitialChatHandoffStore,
  type InitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  host,
  SURFACE,
  NEW_STAGE,
  handOffDraft,
  TYPED,
  PICK,
} from "./landing-composer-stage-fixture";

function savedOpening(id: string): InitialChatHandoff {
  const epicId = "earlier";
  return {
    hostId: "guest-awake",
    userId: "user-a",
    epicId,
    chatId: "chat",
    key: "saved",
    clientActionId: "saved-action",
    messageId: "msg",
    createdAt: 1,
    updatedAt: 1,
    opensNewTask: true,
    content: TYPED,
    settings: PICK,
    worktreeIntent: null,
    placement: null,
    status: "pending",
    failureReason: null,
    opening: {
      draftId: id,
      committed: false,
      intent: null,
      request: createEpicRequestSchemaV15.parse({
        epic: {
          id: epicId,
          title: "Task",
          initialUserPrompt: "hello",
          ticketCount: 0,
          specCount: 0,
          storyCount: 0,
          reviewCount: 0,
          status: "todo",
          createdAt: 1,
          updatedAt: 1,
          createdBy: "user-a",
          version: "2.0.0",
        },
        repoIdentifiers: [],
        workspaces: [],
      }),
    },
  };
}
it("brings back Retry on Send after dismissing a restored opening without issuing a new create", async ({
  signal,
}) => {
  const draft = await handOffDraft(signal, "codex");
  host.companyModels = "luna";
  draft.answerProviders("company");
  const row = savedOpening(draft.id);
  const { handoffs } = useInitialChatHandoffStore.getState();
  onTestFinished(() => {
    useInitialChatHandoffStore.setState({ handoffs });
  });
  act(() => {
    useInitialChatHandoffStore.setState({ handoffs: { [row.key]: row } });
  });
  const retry = () => screen.queryByRole("button", { name: "Retry" });
  expect(retry()).not.toBeNull();
  fireEvent.click(screen.getByTestId("composer-host-notice-dismiss"));
  expect(retry()).toBeNull();
  const begin = vi.fn(() => false);
  host.realBeginTask = begin;
  act(() => host.snapshot?.());
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(host.submittedHost).not.toHaveBeenCalled();

  expect(host.startTask).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(host.retryOpening).toHaveBeenCalledExactlyOnceWith(row);
  expect(begin).not.toHaveBeenCalled();
});

const pack = vi.hoisted(() => ({ blocked: false, retry: vi.fn() }));
vi.mock("@/components/home/hooks/use-composer-pack-gate", () => ({
  useComposerPackGate: () => ({
    blocked: pack.blocked,
    hint: pack.blocked ? "Install failed" : null,
    pack: pack.blocked
      ? {
          pack: "codex",
          line: null,
          pending: true,
          preparing: {
            kind: "error",
            percent: null,
            retryAtMs: null,
            reason: "network",
            fallbackRunnable: false,
          },
        }
      : null,
  }),
}));
vi.mock("@/hooks/host/use-host-supports-method", async (original) => ({
  ...(await original<typeof import("@/hooks/host/use-host-supports-method")>()),
  useHostMethodSchemaVersion: () => ({ major: 1, minor: 1 }),
}));
vi.mock("@/hooks/providers/use-providers-ensure-pack-mutation", () => ({
  useProvidersEnsurePackForClient: () => ({
    mutate: pack.retry,
    isPending: false,
  }),
}));
it("offers a dismissed installation Retry again when the pack blocks Send", async ({
  signal,
}) => {
  const draft = await handOffDraft(signal, "codex");
  host.companyModels = "luna";
  draft.answerProviders("company");
  pack.blocked = true;
  onTestFinished(() => {
    pack.blocked = false;
  });
  draft.redraw();
  expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
  fireEvent.click(screen.getByTestId("composer-host-notice-dismiss"));
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(pack.retry).toHaveBeenCalledTimes(1);
  expect(host.submittedHost).not.toHaveBeenCalled();
});

const away = vi.hoisted(() => ({ speaks: false }));
vi.mock("@/lib/composer/away-computer-notice", async (original) => ({
  ...(await original<typeof import("@/lib/composer/away-computer-notice")>()),
  awayComputerNotice: () =>
    away.speaks
      ? { kind: "mirror", message: "Laptop is offline.", action: null }
      : null,
}));
it("says one thing on the website while a first send has had no answer", async ({
  signal,
}) => {
  setWebApp(true);
  away.speaks = true;
  const draft = await handOffDraft(signal, "codex");
  host.companyModels = "luna";
  draft.answerProviders("company");
  const row = savedOpening(draft.id);
  const { handoffs } = useInitialChatHandoffStore.getState();
  const { byDraftId } = useOpeningSendStore.getState();
  onTestFinished(() => {
    setWebApp(false);
    away.speaks = false;
    useInitialChatHandoffStore.setState({ handoffs });
    useOpeningSendStore.setState({ byDraftId });
  });
  expect(screen.getByText("Laptop is offline.")).toBeDefined();
  act(() => {
    recordStartPageOpening({
      draftId: draft.id,
      content: TYPED,
      settings: PICK,
      createdAt: 1,
    });
    changeStartPageOpening(draft.id, {
      phase: {
        kind: "unanswered",
        task: { ...row, chatId: "chat", hostId: "guest-awake" },
      },
    });
    useInitialChatHandoffStore.setState({ handoffs: { [row.key]: row } });
  });
  expect(screen.getAllByTestId("composer-host-notice")).toHaveLength(1);
  expect(screen.queryByText("Laptop is offline.")).toBeNull();
});

it.for([
  ["says the computer is away again", null],
  ["keeps to the line it still shows", "Your message wasn't sent."],
] as const)(
  "on the website, after a first send ended, %s",
  async ([, line], { signal }) => {
    setWebApp(true);
    away.speaks = true;
    const draft = await handOffDraft(signal, "codex");
    const { byDraftId } = useOpeningSendStore.getState();
    onTestFinished(() => {
      setWebApp(false);
      away.speaks = false;
      useOpeningSendStore.setState({ byDraftId });
    });
    act(() => {
      recordStartPageOpening({
        draftId: draft.id,
        content: TYPED,
        settings: PICK,
        createdAt: 1,
      });
      changeStartPageOpening(draft.id, { phase: { kind: "ended", line } });
    });
    expect(screen.queryByText("Laptop is offline.") !== null).toBe(
      line === null,
    );
    if (line !== null) expect(screen.getByText(line)).toBeDefined();
  },
);

it("dismisses Retry in the unanswered transcript itself", async ({
  signal,
}) => {
  const draft = await handOffDraft(signal, "codex");
  host.companyModels = "luna";
  draft.answerProviders("company");
  const row = savedOpening(draft.id);
  const { handoffs } = useInitialChatHandoffStore.getState();
  const { byDraftId } = useOpeningSendStore.getState();
  onTestFinished(() => {
    useInitialChatHandoffStore.setState({ handoffs });
    useOpeningSendStore.setState({ byDraftId });
  });
  act(() => {
    recordStartPageOpening({
      draftId: draft.id,
      content: TYPED,
      settings: PICK,
      createdAt: 1,
    });
    changeStartPageOpening(draft.id, {
      phase: {
        kind: "unanswered",
        task: { ...row, chatId: "chat", hostId: "guest-awake" },
      },
    });
    useInitialChatHandoffStore.setState({ handoffs: { [row.key]: row } });
  });
  expect(screen.getByTestId("opening-chat").textContent).toContain("Retry");
  fireEvent.click(screen.getByTestId("composer-host-notice-dismiss"));
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(host.retryOpening).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry previous task" }));
  expect(host.retryOpening).toHaveBeenCalledExactlyOnceWith(row);
});

it.for(["new sandbox", "failed provider"] as const)(
  "keeps the saved Retry when a %s intervenes without dismissal",
  async (next, { signal }) => {
    const draft = await handOffDraft(signal, "codex");
    host.companyModels = "luna";
    draft.answerProviders("company");
    const row = savedOpening(draft.id);
    const { handoffs } = useInitialChatHandoffStore.getState();
    onTestFinished(() => {
      useInitialChatHandoffStore.setState({ handoffs });
      pack.blocked = false;
    });
    act(() => {
      useInitialChatHandoffStore.setState({ handoffs: { [row.key]: row } });
    });
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
    if (next === "new sandbox") {
      act(() => {
        useStagedSandboxStore.getState().stage(SURFACE, NEW_STAGE);
      });
      host.startTask.mockReturnValueOnce({
        message: "Retry the previous task before sending another message.",
      });
      const read = Promise.resolve({ data: null, isError: false });
      host.readBalance.mockReturnValueOnce(read);
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Send" }));
        await read;
      });
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    } else {
      pack.blocked = true;
      draft.redraw();
      expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
      fireEvent.click(
        screen.getByRole("button", { name: "Retry previous task" }),
      );
    }
    expect(host.retryOpening).toHaveBeenCalledExactlyOnceWith(row);
    expect(host.submittedHost).not.toHaveBeenCalled();
    expect(host.startTask).not.toHaveBeenCalled();
  },
);

function pressEditorEnter() {
  const editor = new Editor({
    extensions: buildComposerExtensions({
      pickerStore: createComposerPickerStore(),
      getPlaceholder: () => "",
      onSubmit: {
        current: () => {
          host.editorSubmit?.();
        },
      },
      slashProviderId: "codex",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
    content: "hello",
  });
  try {
    act(() => {
      editor.commands.keyboardShortcut("Enter");
    });
  } finally {
    editor.destroy();
  }
}

it.for(["click", "Enter"])(
  "explains an enabled Send by %s with the saved Retry already visible",
  async (method, { signal }) => {
    const draft = await handOffDraft(signal, "codex");
    host.companyModels = "luna";
    draft.answerProviders("company");
    const row = savedOpening(draft.id);
    const { handoffs } = useInitialChatHandoffStore.getState();
    onTestFinished(() => {
      useInitialChatHandoffStore.setState({ handoffs });
    });
    act(() => {
      useInitialChatHandoffStore.setState({ handoffs: { [row.key]: row } });
    });

    const begin = vi.fn(() => false);
    host.realBeginTask = begin;
    const retry = () => screen.getByRole("button", { name: "Retry" });
    expect(retry()).toBeTruthy();
    const message = "Retry the previous task before sending another message.";
    expect(screen.queryByText(message)).toBeNull();
    if (method === "click")
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    else pressEditorEnter();
    expect(screen.getByText(message)).toBeTruthy();
    expect(begin).not.toHaveBeenCalled();
    expect(host.submittedHost).not.toHaveBeenCalled();
    expect(host.retryOpening).not.toHaveBeenCalled();
    fireEvent.click(retry());
    expect(host.retryOpening).toHaveBeenCalledExactlyOnceWith(row);
  },
);
