import type { ChatComposerSubmitInput } from "../chat-composer";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { editorOf, typeInto } from "./composer-editor-dom-support";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import {
  editingUserActions,
  INLINE_EDIT_INITIAL_CONTENT,
  plainUserMessage,
} from "@/components/chat/__tests__/chat-message-user-body-fixtures";
import { UserMessageBody } from "@/components/chat/chat-message-user-body";
import { queryClient } from "@/lib/query-client";
import { queryKeys } from "@/lib/query-keys";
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
  type KeptChat,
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

const viewport = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.phone,
  useIsMobileViewportWhen: (enabled: boolean) => enabled && viewport.phone,
  isMobileViewport: () => viewport.phone,
}));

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
  it.each([
    ["Send", false, false],
    ["Queue", true, false],
    ["Steer", true, true],
    ["phone Send", false, false],
    ["phone Queue", true, false],
  ] as const)(
    "keeps %s on a clean Pi reconnect with delayed lists",
    async (action, turnRunning, steer) => {
      viewport.phone = action.startsWith("phone");
      const old = useSettingsStore.getState().steerOnModEnterEnabled;
      useSettingsStore.setState({ steerOnModEnterEnabled: true });
      const send = vi.fn((_message: ChatComposerSubmitInput) => true);
      const current = { ...FIRST, turnRunning, send };
      const providers = Promise.withResolvers<void>();
      const models = Promise.withResolvers<void>();
      try {
        keptChatsHost.installedPi("1");
        const chats = renderKeptChats([current], current);
        chats.saveProvider(current, "pi");
        await chatsSettled();
        const editor = await chat(current.chatId).findByTestId(
          "composer-editor",
        );
        await waitFor(() => expect(editorOf(editor).isInitialized).toBe(true));
        const press = async (count: number) => {
          typeInto(editor, "hello");
          if (viewport.phone || !turnRunning) {
            const button = await chat(current.chatId).findByRole("button", {
              name: turnRunning ? "Queue" : "Send",
              hidden: true,
            });
            expect(button.matches(":disabled, [aria-disabled=true]")).toBe(
              false,
            );
            if (viewport.phone) fireEvent.click(button);
          }
          if (!viewport.phone)
            fireEvent.keyDown(editor, { key: "Enter", ctrlKey: steer });
          await waitFor(() => expect(send).toHaveBeenCalledTimes(count));
          expect(send.mock.calls[count - 1][0].settings.harnessId).toBe("pi");
          expect(send).toHaveBeenLastCalledWith(
            expect.objectContaining({
              deliveryPolicy: steer ? "after_safe_point" : "auto",
            }),
          );
        };
        keptChatsHost.takeReads();
        keptChatsHost.holdLists(providers.promise, models.promise);
        act(() => keptChatsHost.recover());
        await press(1);
        providers.resolve();
        await waitFor(() =>
          expect(
            keptChatsHost
              .takeReads()
              .some(
                (r) => r.method === "agent.gui.listModels" && r.names === "pi",
              ),
          ).toBe(true),
        );
        await press(2);
        models.reject(new Error("model refresh unavailable"));
        await waitFor(
          () =>
            expect(
              queryClient
                .getQueryCache()
                .findAll()
                .some(
                  (q) =>
                    q.queryKey.includes("agent.gui.listModels") &&
                    q.state.status === "error",
                ),
            ).toBe(true),
          { timeout: 4000 },
        );
        await press(3);
      } finally {
        viewport.phone = false;
        providers.resolve();
        models.resolve();
        useSettingsStore.setState({ steerOnModEnterEnabled: old });
      }
    },
  );
  it("blocks a changed Pi version until that version's model list answers", async () => {
    const send = vi.fn(() => true);
    const current = { ...FIRST, send };
    const models = Promise.withResolvers<void>();
    keptChatsHost.installedPi("1");
    const chats = renderKeptChats([current], current);
    chats.saveProvider(current, "pi");
    await chatsSettled();
    const editor = await chat(current.chatId).findByTestId("composer-editor");
    await waitFor(() => expect(editorOf(editor).isInitialized).toBe(true));
    keptChatsHost.takeReads();
    keptChatsHost.installedPi("2");
    keptChatsHost.holdLists(null, models.promise);
    act(() => keptChatsHost.endTurn(50));
    await waitFor(() =>
      expect(
        keptChatsHost
          .takeReads()
          .some((r) => r.method === "agent.gui.listModels" && r.names === "pi"),
      ).toBe(true),
    );
    typeInto(editor, "still here");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(send).not.toHaveBeenCalled();
    models.resolve();
    await chatsSettled();
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });
  it("keeps the line 1 upgrade check when /btw switches to the default line and back", async () => {
    const send = vi.fn(() => true);
    const current = { ...FIRST, line: 1 as const, send };
    const models = Promise.withResolvers<void>();
    keptChatsHost.lineOne("1.0.0");
    const chats = renderKeptChats([current], current);
    chats.saveProvider(current, "opencode");
    await chatsSettled();
    const editor = await chat(current.chatId).findByTestId("composer-editor");
    await waitFor(() => expect(editorOf(editor).isInitialized).toBe(true));
    const lineRead = () =>
      keptChatsHost
        .takeReads()
        .filter((r) => r.method === "line")
        .map((r) => r.names);
    expect(lineRead()).toContain("1");
    keptChatsHost.lineOne("1.1.0");
    keptChatsHost.holdLists(null, models.promise);
    act(() => keptChatsHost.endTurn(50));
    await waitFor(() => expect(lineRead()).toContain("1"));
    typeInto(editor, "/btw question");
    await waitFor(() => expect(lineRead()).toContain("undefined"));
    act(() => {
      editorOf(editor).commands.setContent("<p>question</p>");
    });
    await waitFor(() => expect(lineRead()).toContain("1"));
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(send).not.toHaveBeenCalled();
    models.resolve();
    await chatsSettled();
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });
  it("holds the saved model on screen when a restored chat and its neighbour share a pending pack", async () => {
    keptChatsHost.installPi();
    const chats = renderKeptChats([FIRST, SECOND], FIRST);
    chats.saveProvider(FIRST, "pi");
    await chat(FIRST.chatId).findByRole("button", {
      name: /Preparing/,
      hidden: true,
    });
    chats.saveProvider(SECOND, "pi");
    chats.showSplit(SECOND, FIRST);
    await chatsSettled();
    for (const current of [FIRST, SECOND]) {
      const pick = await chat(current.chatId).findByRole("button", {
        name: /Preparing/,
        hidden: true,
      });
      expect(pick.querySelector("svg.animate-spin")).not.toBeNull();
    }
  });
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

  it("asks for the skills of its own chat's agent, and only on screen", async () => {
    keptChatsHost.offerAgentSkills();
    const chats = renderKeptChats([FIRST, SECOND], FIRST);
    await chatsSettled();
    expect(agentSkillReads()).toEqual([
      "agent.gui.listAgentSkills task-first first",
    ]);

    chats.show(SECOND);
    await chatsSettled();
    expect(agentSkillReads()).toEqual([
      "agent.gui.listAgentSkills task-second second",
    ]);
  });

  it("asks for what it names its model from while its computer asks for access, and for what starts an agent only once it may be opened", async () => {
    const access: KeptChat["access"] = createStore(() => ({
      wait: { onConfirmation: () => () => undefined },
    }));
    const asked = { ...FIRST, access };
    renderKeptChats([asked], asked);
    await chatsSettled();
    expect(sorted(keptChatsHost.takeReads())).toEqual([
      "agent.gui.listHarnesses",
      "agent.gui.listModels claude",
      "providers.list",
    ]);

    act(() => access.setState({ wait: undefined }));
    await chatsSettled();
    expect(sorted(keptChatsHost.takeReads())).toEqual([
      "agent.gui.listCommands /first",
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

  describe("initial focus of a sent message opened for editing", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function nextFrame(): void {
      act(() => {
        vi.advanceTimersToNextFrame();
      });
    }

    async function readyToEdit() {
      const edited = { ...FIRST, topSlot: <EditableMessage /> };
      const chats = renderKeptChats([edited, SECOND], edited);
      await chatsSettled();
      // Host reads can finish before the inline editor's next focus attempt.
      vi.useFakeTimers({
        toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
      });
      return { chats, edited };
    }

    it.each(["before", "after"])(
      "leaves the caret in the message box when the next frame runs %s the return",
      async (frame) => {
        const { chats, edited } = await readyToEdit();
        fireEvent.click(chat("first").getByRole("button", { name: "Edit" }));
        const [edit, box] = editors("first");
        expect(document.activeElement).toBe(edit);

        chats.show(SECOND);
        expect(document.activeElement).toBe(editors("second")[0]);
        if (frame === "before") nextFrame();

        chats.show(edited);
        expect(document.activeElement).toBe(box);
        nextFrame();
        expect(document.activeElement).toBe(box);
      },
    );

    it("respects a click into the edit box after returning", async () => {
      const { chats, edited } = await readyToEdit();
      fireEvent.click(chat("first").getByRole("button", { name: "Edit" }));
      const [edit, box] = editors("first");
      chats.show(SECOND);
      chats.show(edited);
      expect(document.activeElement).toBe(box);

      // jsdom does not place the caret on click.
      const text = within(edit).getByText("Edit this message").firstChild;
      act(() => {
        edit.focus();
        document.getSelection()?.collapse(text, 2);
      });
      fireEvent.click(edit);
      nextFrame();
      expect(document.activeElement).toBe(edit);
      expect(document.getSelection()?.anchorNode).toBe(text);
      expect(document.getSelection()?.anchorOffset).toBe(2);
    });

    it("still focuses an edit that cannot take focus on its first frame", async () => {
      await readyToEdit();
      const blocked = vi
        .spyOn(HTMLElement.prototype, "focus")
        .mockImplementation(() => undefined);
      try {
        fireEvent.click(chat("first").getByRole("button", { name: "Edit" }));
        nextFrame();
        expect(document.activeElement).not.toBe(editors("first")[0]);
      } finally {
        blocked.mockRestore();
      }
      nextFrame();
      expect(document.activeElement).toBe(editors("first")[0]);
    });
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

/** The agents' skills asked for since the last look. */
function agentSkillReads(): ReadonlyArray<string> {
  return sorted(keptChatsHost.takeReads()).filter((line) =>
    line.startsWith("agent.gui.listAgentSkills"),
  );
}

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
