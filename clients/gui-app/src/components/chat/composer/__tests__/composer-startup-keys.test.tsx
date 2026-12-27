/**
 * Text typed while the window starts: real key events at the window, the real
 * keeper, and the real composer editor taking the text once it is ready.
 */
import { useState } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { isMac } from "@/lib/keybindings/platform";
import { ComposerPromptEditor } from "../composer-prompt-editor";
import type { ComposerPromptEditorHandle } from "../composer-prompt-editor";
import { ComposerStartupTextContext } from "../composer-startup-text-context";
import { createComposerPickerStore } from "../picker/composer-picker-store";

// The keeper asks the platform on every key: each test says which one it is on.
vi.mock("@/lib/keybindings/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/keybindings/platform")>()),
  isMac: vi.fn(() => false),
}));

// The keeper, the bridge and the stores they read keep module state: all are
// imported fresh per test so each test starts with a keeper of its own.
type StartupKeys = typeof import("@/lib/composer/startup-keys");
type Bridge = typeof import("@/components/layout/bridges/startup-keys-bridge");
type CanvasStoreModule = typeof import("@/stores/epics/canvas/store");
type TabsStoreModule = typeof import("@/stores/tabs/store");

type StartupChatTile = import("@/lib/composer/startup-keys").StartupChatTile;

const CHAT: StartupChatTile = {
  epicId: "epic-1",
  chatId: "chat-1",
  viewTabId: "view-1",
  tileInstanceId: "tile-1",
};
const OTHER_CHAT: StartupChatTile = {
  ...CHAT,
  chatId: "chat-2",
  tileInstanceId: "tile-2",
};
/** The same chat in a second view of the task. */
const SECOND_VIEW: StartupChatTile = {
  ...CHAT,
  viewTabId: "view-2",
  tileInstanceId: "tile-3",
};
const USER = "user-1";

let keys: StartupKeys;
let StartupKeysBridge: Bridge["StartupKeysBridge"];
let useEpicCanvasStore: CanvasStoreModule["useEpicCanvasStore"];
let useTabsStore: TabsStoreModule["useTabsStore"];
let seen: KeyboardEvent[] = [];
const noteKey = (event: KeyboardEvent): void => {
  seen.push(event);
};

beforeEach(async () => {
  vi.resetModules();
  keys = await import("@/lib/composer/startup-keys");
  ({ StartupKeysBridge } =
    await import("@/components/layout/bridges/startup-keys-bridge"));
  ({ useEpicCanvasStore } = await import("@/stores/epics/canvas/store"));
  ({ useTabsStore } = await import("@/stores/tabs/store"));
  keys.keepStartupKeys(window);
  seen = [];
  // Registered after the keeper's own, so it sees only what the keeper lets by.
  window.addEventListener("keydown", noteKey);
});

afterEach(() => {
  vi.mocked(isMac).mockReturnValue(false);
  cleanup();
  keys.dropStartupKeys();
  window.removeEventListener("keydown", noteKey);
});

function pressAt(
  target: EventTarget,
  key: string,
  init: KeyboardEventInit,
): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key,
    code: key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

function press(key: string, init: KeyboardEventInit): KeyboardEvent {
  return pressAt(document.body, key, init);
}

function typeText(text: string): void {
  for (const character of text) press(character, {});
}

function docWith(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: text.length === 0 ? [] : [{ type: "text", text }],
      },
    ],
  };
}

function textOf(content: JsonContent): string {
  const own = typeof content.text === "string" ? content.text : "";
  return own + (content.content ?? []).map((child) => textOf(child)).join("");
}

interface Mounted {
  readonly handle: () => ComposerPromptEditorHandle;
  readonly changes: JsonContent[];
  readonly container: HTMLElement;
}

function Harness(props: {
  readonly draft: string;
  readonly tile: StartupChatTile;
  readonly userId: string | null;
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly onChange: (content: JsonContent) => void;
}) {
  const { draft, tile, userId, handleRef, onChange } = props;
  const [pickerStore] = useState(() => createComposerPickerStore());
  const [startupText] = useState(() => ({
    take: () => keys.takeStartupKeys(tile, userId, undefined),
  }));
  return (
    <ComposerStartupTextContext value={startupText}>
      <ComposerPromptEditor
        ref={(instance) => {
          handleRef.current = instance;
        }}
        initialContent={docWith(draft)}
        initialSelection={null}
        pickerStore={pickerStore}
        placeholder="startup-keys"
        editorClassName={undefined}
        isActive={false}
        disabled={false}
        slashProviderId="claude"
        hasPastedImageBytes={null}
        ingestPastedComposerImages={null}
        stabilizeImageAttachmentCaret={false}
        onDocumentChange={onChange}
        onSelectionChange={() => undefined}
        onSubmit={() => undefined}
        onPaste={() => undefined}
        onDragOver={() => undefined}
        onDrop={() => undefined}
        onKeyDown={undefined}
        onFocus={() => undefined}
        onBlur={() => undefined}
        onEditorReady={null}
      />
    </ComposerStartupTextContext>
  );
}

function mountComposer(options: {
  readonly draft: string;
  readonly tile: StartupChatTile;
  readonly userId: string | null;
}): Mounted {
  const handleRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  const changes: JsonContent[] = [];
  const view = render(
    <Harness
      draft={options.draft}
      tile={options.tile}
      userId={options.userId}
      handleRef={handleRef}
      onChange={(content) => changes.push(content)}
    />,
  );
  return {
    container: view.container,
    changes,
    handle: () => {
      const handle = handleRef.current;
      if (handle === null || !handle.isReady()) {
        throw new Error("editor never became ready");
      }
      return handle;
    },
  };
}

function bindRestoredChat(): void {
  keys.bindStartupKeysToChat(CHAT);
  keys.bindStartupKeysToAccount(USER);
}

function mountRestored(draft: string): Mounted {
  return mountComposer({ draft, tile: CHAT, userId: USER });
}

describe("text typed while the window starts", () => {
  it("keeps letters in order during the last layout before the first paint", () => {
    bindRestoredChat();
    typeText("one");
    expect(keys.drainStartupKeys(CHAT, USER, "local")).toBe("one");
    typeText("two");
    expect(keys.drainStartupKeys(CHAT, USER, "local")).toBe("two");
    typeText("three");
    expect(keys.takeStartupKeys(CHAT, USER, "local")).toBe("three");
    expect(keys.hasStartupText(CHAT)).toBe(false);
    expect(press("z", {}).defaultPrevented).toBe(false);
  });

  it("binds a restored local draft before its first claim", () => {
    keys.bindStartupKeysToChat({
      ...CHAT,
      hostId: "local",
      localDraftOwnerUserId: USER,
    });
    keys.bindStartupKeysToAccount(USER);
    typeText("prefix");
    expect(keys.takeStartupKeys(CHAT, USER, "local")).toBeNull();
    const remove = keys.protectStartupKeys(CHAT, {
      hostId: "local",
      userId: USER,
      canSave: () => true,
      save: () => null,
    });
    expect(keys.takeStartupKeys(CHAT, USER, "other")).toBeNull();
    expect(keys.takeStartupKeys(CHAT, USER, "local")).toBe("prefix");
    remove();
  });

  it("delivers remote typing only on the original host without a local claim", () => {
    keys.bindStartupKeysToChat({ ...CHAT, hostId: "remote" });
    keys.bindStartupKeysToAccount(USER);
    typeText("prefix");
    expect(keys.takeStartupKeys(CHAT, USER, "local")).toBeNull();
    expect(keys.takeStartupKeys(CHAT, USER, "remote")).toBe("prefix");
  });

  it("is delivered in order, and no other key listener sees a kept key", () => {
    bindRestoredChat();
    typeText("hello world");

    expect(seen).toEqual([]);
    const mounted = mountRestored("");
    expect(textOf(mounted.handle().getJSON())).toBe("hello world");

    const later = pressAt(document.activeElement ?? document.body, "x", {});
    expect(seen).toEqual([later]);
    expect(textOf(mounted.handle().getJSON())).toBe("hello world");
  });

  it("is delivered as the editor's own edit, reported like typed text", () => {
    bindRestoredChat();
    typeText("abc");

    const mounted = mountRestored("");

    expect(mounted.changes.map(textOf)).toEqual(["abc"]);
  });

  it("is delivered once: a second composer for the chat gets nothing", () => {
    bindRestoredChat();
    typeText("abc");

    mountRestored("");
    cleanup();
    const second = mountRestored("");

    expect(textOf(second.handle().getJSON())).toBe("");
  });

  it("is undone, alone, by one undo", () => {
    bindRestoredChat();
    typeText("abc");
    const mounted = mountRestored("draft");
    expect(textOf(mounted.handle().getJSON())).toContain("abc");
    expect(textOf(mounted.handle().getJSON())).toContain("draft");

    const editorDom = mounted.container.querySelector("[contenteditable]");
    if (editorDom === null) throw new Error("editor dom missing");
    fireEvent.keyDown(editorDom, { key: "z", ctrlKey: true });

    expect(textOf(mounted.handle().getJSON())).toBe("draft");
    expect(textOf(mounted.changes[mounted.changes.length - 1])).toBe("draft");
  });

  describe("keys that end keeping", () => {
    const stops: ReadonlyArray<readonly [string, KeyboardEventInit]> = [
      ["Enter", {}],
      ["Escape", {}],
      ["Tab", {}],
      ["Backspace", {}],
      ["Delete", {}],
      ["ArrowLeft", {}],
      ["Home", {}],
      ["End", {}],
      ["PageUp", {}],
      ["F5", {}],
      ["v", { ctrlKey: true }],
      ["v", { metaKey: true }],
      ["Dead", {}],
    ];

    it.each(stops)(
      "%s keeps what came before, is not replayed and reaches the page",
      (key, init) => {
        bindRestoredChat();
        typeText("ab");
        const stop = press(key, init);
        typeText("cd");

        expect(stop.defaultPrevented).toBe(false);
        expect(seen.map((event) => event.key)).toEqual([key, "c", "d"]);
        expect(textOf(mountRestored("").handle().getJSON())).toBe("ab");
      },
    );

    it.each([
      [
        "a pointer press",
        () => new PointerEvent("pointerdown", { bubbles: true }),
      ],
      [
        "a composition start",
        () => new CompositionEvent("compositionstart", { bubbles: true }),
      ],
    ])("%s", (_name, makeEvent) => {
      bindRestoredChat();
      typeText("ab");
      document.body.dispatchEvent(makeEvent());
      typeText("cd");

      expect(seen.map((event) => event.key)).toEqual(["c", "d"]);
      expect(textOf(mountRestored("").handle().getJSON())).toBe("ab");
    });

    it("does not end for bare Shift, CapsLock or AltGraph, and keeps Space and an AltGr character", () => {
      bindRestoredChat();
      press("a", {});
      press("Shift", { shiftKey: true });
      press("CapsLock", {});
      press("AltGraph", {});
      press("B", { shiftKey: true });
      press(" ", {});
      press("€", { ctrlKey: true, altKey: true, modifierAltGraph: true });

      expect(seen.map((event) => event.key)).toEqual([
        "Shift",
        "CapsLock",
        "AltGraph",
      ]);
      expect(textOf(mountRestored("").handle().getJSON())).toBe("aB €");
    });
  });

  describe("Control and AltGraph", () => {
    it("keeps every character around a Windows AltGr sequence, in order", () => {
      bindRestoredChat();
      press("a", {});
      press("Control", { ctrlKey: true });
      press("AltGraph", { ctrlKey: true, altKey: true });
      press("@", { ctrlKey: true, altKey: true, modifierAltGraph: true });
      press("b", {});

      expect(seen.map((event) => event.key)).toEqual(["Control", "AltGraph"]);
      expect(textOf(mountRestored("").handle().getJSON())).toBe("a@b");
    });

    it("ends keeping on Control with a letter after an AltGr character", () => {
      bindRestoredChat();
      press("a", {});
      press("Control", { ctrlKey: true });
      press("AltGraph", { ctrlKey: true, altKey: true });
      press("@", { ctrlKey: true, altKey: true, modifierAltGraph: true });
      press("Control", { ctrlKey: true });
      const shortcut = press("k", { ctrlKey: true });
      const after = press("b", {});

      expect(shortcut.defaultPrevented).toBe(false);
      expect(after.defaultPrevented).toBe(false);
      expect(textOf(mountRestored("").handle().getJSON())).toBe("a@");
      for (const key of ["Control", "k", "b"]) {
        window.dispatchEvent(
          new KeyboardEvent("keyup", { key, code: key, bubbles: true }),
        );
      }
    });

    it("ends keeping on Control with a letter that is not AltGraph", () => {
      bindRestoredChat();
      typeText("ab");
      press("Control", { ctrlKey: true });
      const shortcut = press("k", { ctrlKey: true });
      typeText("cd");

      expect(shortcut.defaultPrevented).toBe(false);
      expect(seen.map((event) => event.key)).toEqual([
        "Control",
        "k",
        "c",
        "d",
      ]);
      expect(textOf(mountRestored("").handle().getJSON())).toBe("ab");
      // Release what is held so no guard outlives the test.
      for (const key of ["Control", "k"]) {
        window.dispatchEvent(
          new KeyboardEvent("keyup", { key, code: key, bubbles: true }),
        );
      }
    });
  });

  describe("on a Mac, where Option types characters", () => {
    beforeEach(() => {
      vi.mocked(isMac).mockReturnValue(true);
    });

    function releaseKeys(...codes: string[]): void {
      for (const code of codes) {
        window.dispatchEvent(
          new KeyboardEvent("keyup", { key: code, code, bubbles: true }),
        );
      }
    }

    it("keeps an Option character, and a bare Option press neither keeps nor ends", () => {
      bindRestoredChat();
      press("a", {});
      press("Alt", { code: "AltLeft", altKey: true });
      press("@", { code: "KeyL", altKey: true });
      releaseKeys("AltLeft");
      press("b", {});

      expect(seen.map((event) => event.key)).toEqual(["Alt"]);
      expect(textOf(mountRestored("").handle().getJSON())).toBe("a@b");
    });

    it("ends keeping on Option with a digit key, which the app uses as a shortcut", () => {
      bindRestoredChat();
      press("a", {});
      const shortcut = press("¡", { code: "Digit1", altKey: true });
      press("b", {});

      expect(shortcut.defaultPrevented).toBe(false);
      expect(seen).toContain(shortcut);
      expect(textOf(mountRestored("").handle().getJSON())).toBe("a");
      releaseKeys("Digit1", "b");
    });

    it("ends keeping on a dead key", () => {
      bindRestoredChat();
      press("a", {});
      press("Dead", { code: "KeyE", altKey: true });
      press("b", {});

      expect(textOf(mountRestored("").handle().getJSON())).toBe("a");
      releaseKeys("KeyE", "b");
    });
  });

  it("ends keeping on a bare Alt press when not on a Mac", () => {
    bindRestoredChat();
    press("a", {});
    const alt = press("Alt", { code: "AltLeft", altKey: true });
    press("b", {});

    expect(alt.defaultPrevented).toBe(false);
    expect(seen).toContain(alt);
    expect(textOf(mountRestored("").handle().getJSON())).toBe("a");
    window.dispatchEvent(
      new KeyboardEvent("keyup", { key: "Alt", code: "AltLeft" }),
    );
  });

  it("is not kept when typed into a focused field, and ends keeping", () => {
    bindRestoredChat();
    typeText("ab");
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    const inField = pressAt(field, "c", {});
    field.blur();
    typeText("d");

    expect(inField.defaultPrevented).toBe(false);
    expect(seen.map((event) => event.key)).toEqual(["c", "d"]);
    expect(textOf(mountRestored("").handle().getJSON())).toBe("ab");
  });

  describe("dropped", () => {
    const drops: ReadonlyArray<readonly [string, () => void]> = [
      [
        "the restored tab is not a chat",
        () => keys.bindStartupKeysToChat(null),
      ],
      [
        "the focused chat changes",
        () => keys.dropStartupKeysUnless(OTHER_CHAT),
      ],
      ["the focus leaves chats", () => keys.dropStartupKeysUnless(null)],
      ["the chat shows no composer", () => keys.dropStartupKeysFor(CHAT)],
      [
        "another account signs in",
        () => keys.bindStartupKeysToAccount("user-2"),
      ],
      ["the window signs out", () => keys.dropStartupKeys()],
    ];

    it.each(drops)("when %s: nothing is shown, now or later", (_name, drop) => {
      const restoredTabIsChat = _name !== "the restored tab is not a chat";
      if (restoredTabIsChat) keys.bindStartupKeysToChat(CHAT);
      keys.bindStartupKeysToAccount(USER);
      typeText("abc");
      drop();
      const afterDrop = press("z", {});

      const mounted = mountRestored("draft");
      expect(textOf(mounted.handle().getJSON())).toBe("draft");
      expect(mounted.changes).toEqual([]);
      expect(afterDrop.defaultPrevented).toBe(false);
      expect(keys.takeStartupKeys(CHAT, USER, undefined)).toBeNull();
    });

    it("when the composer belongs to another account", () => {
      bindRestoredChat();
      typeText("abc");

      const mounted = mountComposer({
        draft: "draft",
        tile: CHAT,
        userId: "user-2",
      });

      expect(textOf(mounted.handle().getJSON())).toBe("draft");
      expect(keys.takeStartupKeys(CHAT, USER, undefined)).toBeNull();
    });

    it("leaves the text for the restored chat when another chat's composer mounts", () => {
      bindRestoredChat();
      typeText("abc");

      const other = mountComposer({
        draft: "",
        tile: OTHER_CHAT,
        userId: USER,
      });
      expect(textOf(other.handle().getJSON())).toBe("");
      cleanup();

      expect(textOf(mountRestored("").handle().getJSON())).toBe("abc");
    });
  });

  describe("a key held from before the window was ready", () => {
    function editorOf(mounted: Mounted): HTMLElement {
      const dom =
        mounted.container.querySelector<HTMLElement>("[contenteditable]");
      if (dom === null) throw new Error("editor dom missing");
      return dom;
    }

    function release(key: string): void {
      window.dispatchEvent(
        new KeyboardEvent("keyup", { key, code: key, bubbles: true }),
      );
    }

    it("does not repeat into the app or the editor once the text is delivered, and acts again when pressed again", () => {
      bindRestoredChat();
      typeText("ab");
      press("Enter", {});
      const mounted = mountRestored("");
      const dom = editorOf(mounted);
      const editorSaw: KeyboardEvent[] = [];
      dom.addEventListener("keydown", (event) => editorSaw.push(event));
      seen = [];

      const repeat = pressAt(dom, "Enter", { repeat: true });

      expect(repeat.defaultPrevented).toBe(true);
      expect(seen).toEqual([]);
      expect(editorSaw).toEqual([]);

      release("Enter");
      const fresh = pressAt(dom, "Enter", {});

      expect(seen).toEqual([fresh]);
      expect(editorSaw).toEqual([fresh]);
    });

    it("does not swallow the repeat of a key that was kept as text", () => {
      bindRestoredChat();
      typeText("ab");
      const mounted = mountRestored("");
      const dom = editorOf(mounted);
      seen = [];

      const repeat = pressAt(dom, "a", { repeat: true });

      expect(repeat.defaultPrevented).toBe(false);
      expect(seen).toEqual([repeat]);
    });

    function releaseOnly(key: string, init: KeyboardEventInit): void {
      window.dispatchEvent(
        new KeyboardEvent("keyup", { key, code: key, bubbles: true, ...init }),
      );
    }

    it("holds a key pressed with Meta down until it is pressed afresh, as macOS sends no keyup for it", () => {
      bindRestoredChat();
      typeText("ab");
      press("Meta", { metaKey: true });
      press("k", { metaKey: true });
      releaseOnly("Meta", {});
      const mounted = mountRestored("");
      const dom = editorOf(mounted);
      seen = [];

      const stale = pressAt(dom, "k", { repeat: true });
      const fresh = pressAt(dom, "k", {});
      const later = pressAt(dom, "k", { repeat: true });

      expect(stale.defaultPrevented).toBe(true);
      expect(fresh.defaultPrevented).toBe(false);
      expect(later.defaultPrevented).toBe(false);
      expect(seen).toEqual([fresh, later]);
    });

    it("is forgotten when the window loses focus, whose key releases it never sees", () => {
      bindRestoredChat();
      typeText("ab");
      press("Enter", {});
      const mounted = mountRestored("");
      const dom = editorOf(mounted);
      seen = [];

      window.dispatchEvent(new Event("blur"));
      const repeat = pressAt(dom, "Enter", { repeat: true });

      expect(seen).toEqual([repeat]);
    });
  });

  describe("a chat open in two views", () => {
    it("is delivered to the view the window restored, not the one that mounts first", () => {
      keys.bindStartupKeysToChat(SECOND_VIEW);
      keys.bindStartupKeysToAccount(USER);
      typeText("abc");

      const first = mountComposer({ draft: "", tile: CHAT, userId: USER });
      expect(textOf(first.handle().getJSON())).toBe("");
      const second = mountComposer({
        draft: "",
        tile: SECOND_VIEW,
        userId: USER,
      });

      expect(textOf(second.handle().getJSON())).toBe("abc");
      expect(textOf(first.handle().getJSON())).toBe("");
    });
  });

  describe("StartupKeysBridge with the real tab and canvas stores", () => {
    /** The tile the window restored, as the real stores name it. */
    let restored: StartupChatTile = CHAT;

    function mountInRestored(draft: string): Mounted {
      return mountComposer({ draft, tile: restored, userId: USER });
    }

    function openChat(chatId: string): void {
      const canvas = useEpicCanvasStore.getState();
      const tabId = canvas.openEpicTab(CHAT.epicId, "Task");
      canvas.openTileInTab(tabId, {
        type: "chat",
        id: chatId,
        instanceId: `${chatId}-instance`,
        name: chatId,
        hostId: "host-1",
      });
      useTabsStore.getState().setStripOrder([{ kind: "epic", id: tabId }]);
      useTabsStore.getState().focusRef({ kind: "epic", id: tabId });
      restored = {
        epicId: CHAT.epicId,
        chatId,
        viewTabId: tabId,
        tileInstanceId: `${chatId}-instance`,
      };
      keys.bindStartupKeysToChat(restored);
      keys.bindStartupKeysToAccount(USER);
    }

    it("releases the startup guards after a same-pane reorder retries the draft save", () => {
      openChat(CHAT.chatId);
      const { viewTabId } = restored;
      const canvas = useEpicCanvasStore.getState();
      canvas.openTileInTab(viewTabId, {
        type: "chat",
        id: OTHER_CHAT.chatId,
        instanceId: OTHER_CHAT.tileInstanceId,
        name: "Second",
        hostId: "host-1",
      });
      const order = () => {
        const root =
          useEpicCanvasStore.getState().canvasByTabId[viewTabId]?.root;
        if (root?.kind !== "pane") throw new Error("Expected one pane");
        return root;
      };
      const pane = order().id;
      canvas.setActiveTileTab(viewTabId, pane, restored.tileInstanceId);
      const reorder = () =>
        canvas.moveTabOnTabStrip(viewTabId, {
          sourcePaneId: pane,
          targetPaneId: pane,
          targetIndex: 0,
          tabId: OTHER_CHAT.tileInstanceId,
        });
      const retry = vi.fn(() => true);
      const save = vi.fn(() => retry);
      keys.protectStartupKeys(restored, {
        hostId: "host-1",
        userId: USER,
        canSave: () => true,
        save,
      });
      typeText("draft");
      reorder();
      expect(order().tabInstanceIds[0]).toBe(restored.tileInstanceId);
      expect(save).toHaveBeenCalledWith("draft");
      const remove = vi.spyOn(window, "removeEventListener");
      try {
        reorder();
        expect(order().tabInstanceIds[0]).toBe(OTHER_CHAT.tileInstanceId);
        expect(save).toHaveBeenCalledTimes(1);
        expect(retry).toHaveBeenCalledTimes(1);
        expect(remove.mock.calls.map(([type]) => type)).toEqual(
          expect.arrayContaining(["keydown", "keyup", "blur"]),
        );
      } finally {
        remove.mockRestore();
      }
      const editor =
        mountInRestored("draft").container.querySelector("[contenteditable]");
      if (!editor) throw new Error("Missing editor");
      const typed = vi.fn();
      editor.addEventListener("keydown", typed);
      const key = pressAt(editor, "x", {});
      expect(typed).toHaveBeenCalledWith(key);
      expect(key.defaultPrevented).toBe(false);
    });

    it("keeps the text while the restored chat stays focused", () => {
      openChat(CHAT.chatId);
      render(<StartupKeysBridge admitted />);
      typeText("abc");

      act(() => {
        useEpicCanvasStore.setState({});
      });

      expect(textOf(mountInRestored("").handle().getJSON())).toBe("abc");
    });

    it("drops the text when the window focuses another chat", () => {
      openChat(CHAT.chatId);
      render(<StartupKeysBridge admitted />);
      typeText("abc");

      act(() => {
        const canvas = useEpicCanvasStore.getState();
        const tabId = canvas.activeTabId;
        if (tabId === null) throw new Error("no active tab");
        canvas.openTileInTab(tabId, {
          type: "chat",
          id: OTHER_CHAT.chatId,
          instanceId: "chat-2-instance",
          name: "chat-2",
          hostId: "host-1",
        });
      });

      expect(textOf(mountInRestored("").handle().getJSON())).toBe("");
    });

    it("drops the text when the window is not admitted", () => {
      openChat(CHAT.chatId);
      typeText("abc");

      render(<StartupKeysBridge admitted={false} />);

      expect(textOf(mountInRestored("").handle().getJSON())).toBe("");
    });
  });
});
