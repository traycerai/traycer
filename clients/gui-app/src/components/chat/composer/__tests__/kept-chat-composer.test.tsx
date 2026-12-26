import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  editingUserActions,
  INLINE_EDIT_INITIAL_CONTENT,
  plainUserMessage,
} from "@/components/chat/__tests__/chat-message-user-body-fixtures";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
import { epicHoldsUnsavedDraft } from "@/lib/epics/epic-draft-guard";
import type { VoiceDictationState } from "@/hooks/composer/use-voice-dictation";
import { HarnessModelPicker } from "@/components/home/pickers/harness-model-picker";
import {
  getActiveModelPicker,
  toggleActiveModelPicker,
} from "@/lib/commands/active-model-picker-registry";
import { getFocusedComposerControls } from "@/lib/commands/composer-controls-registry";
import { createComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import {
  chatsSettled,
  keptChat,
  renderKeptChats,
  resetKeptChats,
} from "./kept-chats-fixture";
import {
  KEPT_CHATS_HOST_ID,
  keptChatsHost,
  type ListRead,
} from "./kept-chats-host";

/**
 * A chat whose task waits behind the screen, with its real message box. What
 * a person must not notice: nothing. What it must not cost: a draw of the box
 * at a switch. `surface-presence.test.tsx` holds the tool's own claims.
 */

const draws = vi.hoisted(() => ({ box: 0, picker: 0, editor: 0 }));
const toasts = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return {
    ...actual,
    toast: Object.assign(vi.fn(), actual.toast, toasts),
  };
});

const voice = vi.hoisted(
  (): { state: VoiceDictationState; sessionOpen: boolean } => ({
    state: "idle",
    sessionOpen: false,
  }),
);
// The recorder alone: it needs a microphone.
vi.mock("@/hooks/composer/use-voice-dictation", () => ({
  useVoiceDictation: () => ({
    ...voice,
    errorMessage: null,
    failureClass: null,
    permissionDenied: false,
    start: vi.fn(),
    stop: vi.fn(),
    toggle: vi.fn(),
    cancel: vi.fn(),
    getStream: () => null,
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => keptChatsHost.client,
}));

// Counted inside each component, by a hook it alone calls once in every draw.
vi.mock("../picker/use-composer-picker-items", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../picker/use-composer-picker-items")
    >();
  return {
    ...actual,
    useComposerPickerItems: (
      ...args: Parameters<typeof actual.useComposerPickerItems>
    ) => {
      draws.box += 1;
      actual.useComposerPickerItems(...args);
    },
  };
});
vi.mock(
  "@/components/home/pickers/harness-model-picker-state",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/home/pickers/harness-model-picker-state")
      >();
    return {
      ...actual,
      useHarnessModelPickerState: (
        ...args: Parameters<typeof actual.useHarnessModelPickerState>
      ) => {
        draws.picker += 1;
        return actual.useHarnessModelPickerState(...args);
      },
    };
  },
);
vi.mock("@tiptap/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/react")>();
  return {
    ...actual,
    useEditor: (...args: Parameters<typeof actual.useEditor>) => {
      draws.editor += 1;
      return actual.useEditor(...args);
    },
  };
});

const FIRST = keptChat("first");
const SECOND = keptChat("second");
const THIRD = keptChat("third");

/** A picker on another provider than the box, as the routing chooser's is. */
function CodexPicker(): ReactNode {
  const [store] = useState(() =>
    createComposerToolbarStore({
      purpose: "setting",
      reasoningFallback: "model-default",
      seedKey: "codex-picker",
      values: {
        ultracode: false,
        permission: "supervised",
        selection: {
          harnessId: "codex",
          modelSlug: "default",
          profileId: null,
        },
        reasoning: "",
        serviceTier: "",
      },
      onSettingsChange: null,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      hostId: null,
    }),
  );
  return (
    <HarnessModelPicker
      withUltracode={false}
      labelDisplay="model-only"
      store={store}
      maxModeContext={{ kind: "none" }}
      withServiceTier={false}
      withReasoning
      disabled={false}
      registerActivation={false}
      createProfileHostId={KEPT_CHATS_HOST_ID}
      runTargetHostId={KEPT_CHATS_HOST_ID}
      profileAdmission={null}
      terminalLoginSurface={null}
      embedding={null}
    />
  );
}

/** A sent message above the box, which its button opens to be edited. */
function EditableMessage(): ReactNode {
  const [editing, setEditing] = useState(false);
  if (editing) {
    return (
      <UserMessageBody
        actions={editingUserActions(INLINE_EDIT_INITIAL_CONTENT)}
        message={plainUserMessage("Edit this message")}
      />
    );
  }
  return (
    <button type="button" onClick={() => setEditing(true)}>
      Edit
    </button>
  );
}

function resetDraws(): void {
  Object.assign(draws, { box: 0, picker: 0, editor: 0 });
}

function chat(name: string) {
  return within(screen.getByRole("region", { name, hidden: true }));
}

/** The button that opens the chat's model picker; it names the model. */
function modelPicker(name: string): HTMLElement {
  return chat(name).getByRole("button", { name: /Default/, hidden: true });
}

/** The editors of the chat, from its first message down to its box. */
function editors(name: string): ReadonlyArray<HTMLElement> {
  return chat(name).getAllByRole("textbox", { hidden: true });
}

function modelPickerOpen(name: string): boolean {
  return modelPicker(name).getAttribute("aria-expanded") === "true";
}

beforeEach(() => {
  resetKeptChats();
  resetDraws();
  toasts.error.mockClear();
  toasts.success.mockClear();
});
afterEach(cleanup);

describe("a chat's message box, when its task leaves the screen and returns", () => {
  it("is not drawn, nor are its editor and its model picker", async () => {
    const chats = renderKeptChats([FIRST, SECOND], FIRST);
    await chatsSettled();
    chats.show(SECOND);
    await chatsSettled();
    chats.show(FIRST);
    await chatsSettled();
    resetDraws();

    chats.show(SECOND);
    await chatsSettled();
    chats.show(FIRST);
    await chatsSettled();

    expect(draws).toEqual({ box: 0, picker: 0, editor: 0 });
  });

  it("draws the closed model pickers once when a turn moves the account's usage, and nothing at the next switch", async () => {
    const chats = renderKeptChats([FIRST, SECOND, THIRD], FIRST);
    await chatsSettled();
    chats.show(SECOND);
    await chatsSettled();
    chats.show(THIRD);
    await chatsSettled();
    chats.show(FIRST);
    await chatsSettled();
    resetDraws();

    act(() => keptChatsHost.endTurn(1_000));
    await chatsSettled();
    const afterTurn = { ...draws };
    resetDraws();
    chats.show(SECOND);
    await chatsSettled();

    expect({ afterTurn, atSwitch: { ...draws } }).toEqual({
      afterTurn: { box: 0, picker: 3, editor: 0 },
      atSwitch: { box: 0, picker: 0, editor: 0 },
    });
  });

  it("asks for its lists when it first shows, and only for the model routes when it returns", async () => {
    const chats = renderKeptChats([FIRST, SECOND], FIRST);
    await chatsSettled();
    expect(sorted(keptChatsHost.takeReads())).toEqual([
      "agent.gui.listCommands /first",
      "agent.gui.listHarnesses",
      "agent.gui.listModels claude",
      "providers.list",
      "providers.readModelRoutes /first",
    ]);

    chats.show(SECOND);
    await chatsSettled();
    expect(sorted(keptChatsHost.takeReads())).toEqual([
      "agent.gui.listCommands /second",
      "providers.readModelRoutes /second",
    ]);

    chats.show(FIRST);
    await chatsSettled();
    expect(sorted(keptChatsHost.takeReads())).toEqual([
      "providers.readModelRoutes /first",
    ]);
  });

  it("asks once for a list that went stale behind the screen, and only on its return", async () => {
    const chats = renderKeptChats([FIRST, SECOND], FIRST);
    await chatsSettled();
    chats.show(SECOND);
    await chatsSettled();
    keptChatsHost.takeReads();

    await act(async () => {
      await queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("agent.gui.listCommands"),
      });
    });
    await chatsSettled();
    expect(sorted(keptChatsHost.takeReads())).toEqual([
      "agent.gui.listCommands /second",
    ]);

    chats.show(FIRST);
    await chatsSettled();
    expect(sorted(keptChatsHost.takeReads())).toEqual([
      "agent.gui.listCommands /first",
      "providers.readModelRoutes /first",
    ]);
  });

  it("asks for the models of another picker above the box, and only on screen", async () => {
    const routed = { ...FIRST, topSlot: <CodexPicker /> };
    const chats = renderKeptChats([routed, SECOND], routed);
    await chatsSettled();
    expect(modelReads()).toEqual([
      "agent.gui.listModels claude",
      "agent.gui.listModels codex",
    ]);

    chats.show(SECOND);
    await chatsSettled();
    await act(async () => {
      await queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("agent.gui.listModels"),
      });
    });
    await chatsSettled();
    expect(modelReads()).toEqual(["agent.gui.listModels claude"]);

    chats.show(routed);
    await chatsSettled();
    expect(modelReads()).toEqual(["agent.gui.listModels codex"]);
  });

  it("starts the provider that a chat's saved settings move to on screen, and not behind it", async () => {
    const chats = renderKeptChats([FIRST, SECOND], FIRST);
    await chatsSettled();
    chats.show(SECOND);
    await chatsSettled();
    keptChatsHost.takeReads();

    chats.saveProvider(FIRST, "codex");
    await chatsSettled();
    expect(sorted(keptChatsHost.takeReads())).toEqual([]);

    // With no folder it is the picker's, which only starts the provider.
    chats.saveProvider(SECOND, "codex");
    await chatsSettled();
    expect(sorted(keptChatsHost.takeReads())).toEqual([
      "agent.gui.listCommands",
      "agent.gui.listCommands /second",
      "agent.gui.listModels codex",
    ]);
  });

  it("does not start the provider it is moved to as it leaves", async () => {
    const chats = renderKeptChats([FIRST, SECOND], FIRST);
    await chatsSettled();
    chats.show(SECOND);
    await chatsSettled();
    chats.show(FIRST);
    await chatsSettled();
    keptChatsHost.takeReads();

    act(() => {
      chats.show(SECOND);
      chats.saveProvider(FIRST, "codex");
    });
    await chatsSettled();
    expect(sorted(keptChatsHost.takeReads())).toEqual([
      "providers.readModelRoutes /second",
    ]);
  });

  it("leaves a reconnected computer to the chat on screen", async () => {
    const chats = renderKeptChats([FIRST, SECOND, THIRD], FIRST);
    await chatsSettled();
    chats.show(SECOND);
    await chatsSettled();
    chats.show(THIRD);
    await chatsSettled();
    keptChatsHost.takeReads();

    act(() => keptChatsHost.reconnect());
    await chatsSettled();
    expect(sorted(keptChatsHost.takeReads())).toEqual([
      "agent.gui.listHarnesses",
      "providers.list",
      "providers.readModelRoutes /third",
    ]);
  });

  it("follows no list that nobody asks for, but those a menu asks for as it opens", async () => {
    renderKeptChats([FIRST], FIRST);
    await chatsSettled();
    fireEvent.click(modelPicker("first"));
    await chatsSettled();
    const unasked = queryClient
      .getQueryCache()
      .findAll({ queryKey: queryKeys.hostScope(KEPT_CHATS_HOST_ID) })
      .filter((query) => query.getObserversCount() > 0 && !query.isActive())
      .map(({ queryKey }) =>
        JSON.stringify(queryKey).includes('"harnessId":"codex"')
          ? `${String(queryKey[2])} codex`
          : String(queryKey[2]),
      );
    expect([...new Set(unasked)].toSorted()).toEqual([
      // Another provider's, which the open picker shows from the cache alone.
      "agent.gui.listModels codex",
      "autoJudge.get",
      "epic.listCollaborators",
      "host.getRateLimitUsage",
      "mention.githubCatalog",
      "mention.githubSearch",
      "worktree.listBindingsForEpic",
    ]);
  });

  it("holds its task while a picked provider's models load, and lets it go once the pick is settled", async () => {
    const chats = renderKeptChats([FIRST, SECOND, THIRD], FIRST);
    await chatsSettled();
    const answerModels = keptChatsHost.holdModels();
    act(() => getFocusedComposerControls()?.controls.switchHarness("codex"));
    expect(epicHoldsUnsavedDraft(FIRST.epicId)).toBe(true);

    chats.show(SECOND);
    chats.show(THIRD);
    expect(epicHoldsUnsavedDraft(FIRST.epicId)).toBe(true);
    expect(epicHoldsUnsavedDraft(SECOND.epicId)).toBe(false);

    answerModels();
    await waitFor(() =>
      expect(epicHoldsUnsavedDraft(FIRST.epicId)).toBe(false),
    );
    chats.show(FIRST);
    expect(getFocusedComposerControls()?.catalogSelection.harnessId).toBe(
      "codex",
    );
  });

  it.each([
    { state: "requesting", sessionOpen: false, held: true },
    { state: "recording", sessionOpen: false, held: true },
    { state: "transcribing", sessionOpen: false, held: true },
    { state: "idle", sessionOpen: true, held: true },
    { state: "error", sessionOpen: false, held: false },
  ] as const)(
    "holds its task for speech not written yet: $state, open $sessionOpen",
    async ({ state, sessionOpen, held }) => {
      onTestFinished(() => {
        Object.assign(voice, { state: "idle", sessionOpen: false });
      });
      Object.assign(voice, { state, sessionOpen });
      renderKeptChats([FIRST], FIRST);
      await chatsSettled();
      expect(epicHoldsUnsavedDraft(FIRST.epicId)).toBe(held);
    },
  );

  it("closes its model picker when it leaves, and comes back with it closed", async () => {
    const chats = renderKeptChats([FIRST, SECOND], FIRST);
    await chatsSettled();
    fireEvent.click(modelPicker("first"));
    expect(modelPickerOpen("first")).toBe(true);

    chats.show(SECOND);
    expect(modelPickerOpen("first")).toBe(false);

    chats.show(FIRST);
    await chatsSettled();
    expect(modelPickerOpen("first")).toBe(false);
  });

  it("returns with the caret in the message box, also while a sent message is being edited", async () => {
    const edited = { ...FIRST, topSlot: <EditableMessage /> };
    const chats = renderKeptChats([edited, SECOND], edited);
    await chatsSettled();
    fireEvent.click(chat("first").getByRole("button", { name: "Edit" }));
    await waitFor(() => expect(editors("first")).toHaveLength(2));
    const [edit, box] = editors("first");
    await waitFor(() => expect(document.activeElement).toBe(edit));

    chats.show(SECOND);
    await waitFor(() =>
      expect(document.activeElement).toBe(editors("second")[0]),
    );

    chats.show(edited);
    await chatsSettled();
    expect(document.activeElement).toBe(box);
  });

  it("gives the model picker's shortcut and the palette's picks to the chat on screen", async () => {
    const chats = renderKeptChats([FIRST, SECOND], FIRST);
    await chatsSettled();
    const firstControls = getFocusedComposerControls();
    chats.show(SECOND);
    expect(getFocusedComposerControls()).not.toBe(firstControls);
    act(() => {
      toggleActiveModelPicker();
    });
    expect([modelPickerOpen("first"), modelPickerOpen("second")]).toEqual([
      false,
      true,
    ]);
    act(() => {
      toggleActiveModelPicker();
    });

    chats.show(FIRST);
    act(() => {
      toggleActiveModelPicker();
    });
    expect([modelPickerOpen("first"), modelPickerOpen("second")]).toEqual([
      true,
      false,
    ]);
    cleanup();
    expect(getActiveModelPicker()).toBeNull();
    expect(getFocusedComposerControls()).toBeNull();
  });

  it("says once that a provider is signed out, whichever chats are kept", async () => {
    const names = ["a", "b", "c", "d", "e", "f"].map(keptChat);
    const [front] = names;
    const chats = renderKeptChats(names, front);
    await chatsSettled();
    for (const kept of names) {
      chats.show(kept);
      await chatsSettled();
    }
    chats.show(front);
    await chatsSettled();

    keptChatsHost.setSignedIn(false);
    act(() => keptChatsHost.reconnect());
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    await chatsSettled();
    expect(toasts.error).toHaveBeenCalledTimes(1);

    keptChatsHost.setSignedIn(true);
    act(() => keptChatsHost.reconnect());
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    await chatsSettled();
    expect(toasts.success).toHaveBeenCalledTimes(1);
  });

  it("returns as the half of a split without the focus, as such a half is", async () => {
    const chats = renderKeptChats([FIRST, SECOND], FIRST);
    await chatsSettled();
    chats.show(SECOND);
    await chatsSettled();

    chats.showSplit(SECOND, FIRST);
    act(() => {
      toggleActiveModelPicker();
    });
    expect([modelPickerOpen("first"), modelPickerOpen("second")]).toEqual([
      false,
      true,
    ]);
  });
});

/** The model lists asked for since the last look. */
function modelReads(): ReadonlyArray<string> {
  return sorted(keptChatsHost.takeReads()).filter((line) =>
    line.startsWith("agent.gui.listModels"),
  );
}

function sorted(reads: ReadonlyArray<ListRead>): ReadonlyArray<string> {
  return reads
    .map(({ method, names }) =>
      names === null ? method : `${method} ${names}`,
    )
    .toSorted();
}
