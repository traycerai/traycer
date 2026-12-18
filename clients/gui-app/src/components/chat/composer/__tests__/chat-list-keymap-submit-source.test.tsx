import { afterEach, describe, expect, it, vi } from "vitest";
import { Editor } from "@tiptap/core";

import { buildComposerExtensions } from "../editor/editor-config";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "../picker/composer-picker-store";
import type { ChatComposerSubmitSource } from "@/lib/chats/resolve-steer-submit";
import { ROOT_MENTION_STEP } from "@/lib/composer/mentions";
import { chatSearchMoreEntry } from "@/lib/composer/mentions/chat-search-rows";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";

/**
 * Real ChatListKeymap source wiring (decisions 12, 16).
 *
 * Exercises the Tiptap keymap path - not a direct `submitDraft("mod-enter")`
 * call - so Enter/Mod-Enter and the picker commit-then-submit chord stay pinned.
 */

const editors: Editor[] = [];
const elements: HTMLElement[] = [];

afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
  elements.splice(0).forEach((element) => element.remove());
});

describe("ChatListKeymap submit source", () => {
  it("dispatches plain Enter as source 'enter'", () => {
    const sources: ChatComposerSubmitSource[] = [];
    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore: createComposerPickerStore(),
    });
    editor.commands.insertContent("hello");

    expect(editor.commands.keyboardShortcut("Enter")).toBe(true);
    expect(sources).toEqual(["enter"]);
  });

  it("dispatches Mod-Enter as source 'mod-enter'", () => {
    const sources: ChatComposerSubmitSource[] = [];
    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore: createComposerPickerStore(),
    });
    editor.commands.insertContent("steer me");

    expect(editor.commands.keyboardShortcut("Mod-Enter")).toBe(true);
    expect(sources).toEqual(["mod-enter"]);
  });

  it("commits an open picker then submits as mod-enter on Mod-Enter (decision 12)", () => {
    const sources: ChatComposerSubmitSource[] = [];
    const commit = vi.fn();
    const pickerStore = createComposerPickerStore();
    // Build the editor first so the slash suggestion plugin does not race
    // and replace the session we open below.
    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore,
    });
    editor.commands.insertContent("steer with picker");

    pickerStore.getState().openPicker({
      sessionId: 1,
      kind: "slash",
      slashScope: "all",
      slashTrigger: "/",
      range: { from: 1, to: 2 },
      query: "te",
      commit,
      dismiss: null,
      focusEditor: null,
      clientRect: null,
    });
    pickerStore.getState().setItems({
      sessionId: 1,
      kind: "slash",
      query: "te",
      slashScope: "all",
      step: ROOT_MENTION_STEP,
      items: [slashPickerItem()],
      loading: false,
      loadFailed: false,
      retryLoad: null,
    });

    expect(pickerStore.getState().open).toBe(true);
    expect(pickerStore.getState().items).toHaveLength(1);

    expect(editor.commands.keyboardShortcut("Mod-Enter")).toBe(true);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(sources).toEqual(["mod-enter"]);
  });

  it("absorbs plain Enter on an open picker without submitting", () => {
    const sources: ChatComposerSubmitSource[] = [];
    const commit = vi.fn();
    const pickerStore = createComposerPickerStore();
    pickerStore.getState().openPicker({
      sessionId: 1,
      kind: "slash",
      slashScope: "all",
      slashTrigger: "/",
      range: { from: 1, to: 2 },
      query: "te",
      commit,
      dismiss: null,
      focusEditor: null,
      clientRect: null,
    });
    pickerStore.getState().setItems({
      sessionId: 1,
      kind: "slash",
      query: "te",
      slashScope: "all",
      step: ROOT_MENTION_STEP,
      items: [slashPickerItem()],
      loading: false,
      loadFailed: false,
      retryLoad: null,
    });

    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore,
    });

    expect(editor.commands.keyboardShortcut("Enter")).toBe(true);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(sources).toEqual([]);
  });

  it("absorbs Mod-Enter when the open picker's active item refuses to commit (F6)", () => {
    // Disabled/loading rows make commitActiveItem return false; Mod-Enter must
    // NOT fall through to onSubmit (mirrors Enter absorption).
    const sources: ChatComposerSubmitSource[] = [];
    const commit = vi.fn();
    const pickerStore = createComposerPickerStore();
    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore,
    });
    editor.commands.insertContent("half typed trigger");

    pickerStore.getState().openPicker({
      sessionId: 1,
      kind: "slash",
      slashScope: "skills",
      slashTrigger: "/",
      range: { from: 1, to: 2 },
      query: "pl",
      commit,
      dismiss: null,
      focusEditor: null,
      clientRect: null,
    });
    pickerStore.getState().setItems({
      sessionId: 1,
      kind: "slash",
      query: "pl",
      slashScope: "skills",
      step: ROOT_MENTION_STEP,
      items: [disabledSlashPickerItem()],
      loading: false,
      loadFailed: false,
      retryLoad: null,
    });

    expect(pickerStore.getState().open).toBe(true);
    // commitActiveItem returns false for a disabled active row.
    expect(pickerStore.getState().commitActiveItem()).toBe(false);

    expect(editor.commands.keyboardShortcut("Mod-Enter")).toBe(true);
    // The keymap called commitActiveItem (refused) and must NOT submit.
    expect(sources).toEqual([]);
  });

  describe("open picker owns Enter and Mod-Enter when it cannot commit (F4)", () => {
    // An open picker keys off state.open only (not items.length). Empty,
    // loading, and refusing active rows all absorb both chords; only a
    // successful commit lets Mod-Enter proceed to submit.
    const cases: ReadonlyArray<{
      readonly name: string;
      readonly prepare: (pickerStore: ComposerPickerStore) => void;
    }> = [
      {
        name: "empty items",
        prepare: (pickerStore) => {
          pickerStore.getState().openPicker({
            sessionId: 1,
            kind: "slash",
            slashScope: "all",
            slashTrigger: "/",
            range: { from: 1, to: 2 },
            query: "zz",
            commit: vi.fn(),
            dismiss: null,
            focusEditor: null,
            clientRect: null,
          });
          pickerStore.getState().setItems({
            sessionId: 1,
            kind: "slash",
            query: "zz",
            slashScope: "all",
            step: ROOT_MENTION_STEP,
            items: [],
            loading: false,
            loadFailed: false,
            retryLoad: null,
          });
        },
      },
      {
        name: "loading with empty items",
        prepare: (pickerStore) => {
          pickerStore.getState().openPicker({
            sessionId: 1,
            kind: "slash",
            slashScope: "all",
            slashTrigger: "/",
            range: { from: 1, to: 2 },
            query: "te",
            commit: vi.fn(),
            dismiss: null,
            focusEditor: null,
            clientRect: null,
          });
          pickerStore.getState().setItems({
            sessionId: 1,
            kind: "slash",
            query: "te",
            slashScope: "all",
            step: ROOT_MENTION_STEP,
            items: [],
            loading: true,
            loadFailed: false,
            retryLoad: null,
          });
        },
      },
      {
        name: "active item disabled/refusing",
        prepare: (pickerStore) => {
          pickerStore.getState().openPicker({
            sessionId: 1,
            kind: "slash",
            slashScope: "skills",
            slashTrigger: "/",
            range: { from: 1, to: 2 },
            query: "pl",
            commit: vi.fn(),
            dismiss: null,
            focusEditor: null,
            clientRect: null,
          });
          pickerStore.getState().setItems({
            sessionId: 1,
            kind: "slash",
            query: "pl",
            slashScope: "skills",
            step: ROOT_MENTION_STEP,
            items: [disabledSlashPickerItem()],
            loading: false,
            loadFailed: false,
            retryLoad: null,
          });
        },
      },
    ];

    for (const testCase of cases) {
      it(`absorbs Enter and Mod-Enter when open picker cannot commit (${testCase.name})`, () => {
        const sources: ChatComposerSubmitSource[] = [];
        const pickerStore = createComposerPickerStore();
        const { editor } = makeEditor({
          onSubmit: (source) => {
            sources.push(source);
          },
          pickerStore,
        });
        editor.commands.insertContent("half typed trigger");
        testCase.prepare(pickerStore);

        expect(pickerStore.getState().open).toBe(true);
        expect(pickerStore.getState().commitActiveItem()).toBe(false);

        expect(editor.commands.keyboardShortcut("Enter")).toBe(true);
        expect(sources).toEqual([]);

        expect(editor.commands.keyboardShortcut("Mod-Enter")).toBe(true);
        expect(sources).toEqual([]);
      });
    }

    it("commits then submits as mod-enter when the active item is enabled (F4 committable)", () => {
      const sources: ChatComposerSubmitSource[] = [];
      const commit = vi.fn();
      const pickerStore = createComposerPickerStore();
      const { editor } = makeEditor({
        onSubmit: (source) => {
          sources.push(source);
        },
        pickerStore,
      });
      editor.commands.insertContent("steer with picker");

      pickerStore.getState().openPicker({
        sessionId: 1,
        kind: "slash",
        slashScope: "all",
        slashTrigger: "/",
        range: { from: 1, to: 2 },
        query: "te",
        commit,
        dismiss: null,
        focusEditor: null,
        clientRect: null,
      });
      pickerStore.getState().setItems({
        sessionId: 1,
        kind: "slash",
        query: "te",
        slashScope: "all",
        step: ROOT_MENTION_STEP,
        items: [slashPickerItem()],
        loading: false,
        loadFailed: false,
        retryLoad: null,
      });

      expect(pickerStore.getState().open).toBe(true);
      expect(pickerStore.getState().items).toHaveLength(1);

      expect(editor.commands.keyboardShortcut("Mod-Enter")).toBe(true);
      expect(commit).toHaveBeenCalledTimes(1);
      expect(sources).toEqual(["mod-enter"]);
    });

    it("commits Enter without submitting when the active item is enabled (F4)", () => {
      const sources: ChatComposerSubmitSource[] = [];
      const commit = vi.fn();
      const pickerStore = createComposerPickerStore();
      const { editor } = makeEditor({
        onSubmit: (source) => {
          sources.push(source);
        },
        pickerStore,
      });

      pickerStore.getState().openPicker({
        sessionId: 1,
        kind: "slash",
        slashScope: "all",
        slashTrigger: "/",
        range: { from: 1, to: 2 },
        query: "te",
        commit,
        dismiss: null,
        focusEditor: null,
        clientRect: null,
      });
      pickerStore.getState().setItems({
        sessionId: 1,
        kind: "slash",
        query: "te",
        slashScope: "all",
        step: ROOT_MENTION_STEP,
        items: [slashPickerItem()],
        loading: false,
        loadFailed: false,
        retryLoad: null,
      });

      expect(editor.commands.keyboardShortcut("Enter")).toBe(true);
      expect(commit).toHaveBeenCalledTimes(1);
      expect(sources).toEqual([]);
    });
  });
});

describe("ChatListKeymap while a key is held since it ran a row that acts in the picker", () => {
  // A picker the suggestion plugin did not open: its keys reach the keymap.
  function openWithActionRow(runs: { count: number }): {
    readonly editor: Editor;
    readonly sources: ChatComposerSubmitSource[];
    readonly press: (
      init: Pick<KeyboardEventInit, "key" | "ctrlKey" | "repeat">,
    ) => KeyboardEvent;
  } {
    const sources: ChatComposerSubmitSource[] = [];
    const pickerStore = createComposerPickerStore();
    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore,
    });
    editor.commands.insertContent("steer me");
    const entry = chatSearchMoreEntry(() => {
      runs.count += 1;
    });
    pickerStore.getState().openPicker({
      sessionId: 1,
      kind: "mention",
      slashScope: null,
      slashTrigger: null,
      range: { from: 1, to: 2 },
      query: "alpha",
      commit: () => {
        if (entry.action.kind === "run") entry.action.run();
      },
      dismiss: null,
      focusEditor: null,
      clientRect: null,
    });
    pickerStore.getState().setItems({
      sessionId: 1,
      kind: "mention",
      query: "alpha",
      slashScope: null,
      step: ROOT_MENTION_STEP,
      items: [{ id: entry.id, kind: "mention", entry }],
      loading: false,
      loadFailed: false,
      retryLoad: null,
    });
    const press = (
      init: Pick<KeyboardEventInit, "key" | "ctrlKey" | "repeat">,
    ): KeyboardEvent => {
      const event = new KeyboardEvent("keydown", {
        ...init,
        bubbles: true,
        cancelable: true,
      });
      editor.view.dom.dispatchEvent(event);
      return event;
    };
    return { editor, sources, press };
  }

  it("runs the row once and swallows the repeats of Enter", () => {
    const runs = { count: 0 };
    const { sources, press } = openWithActionRow(runs);

    press({ key: "Enter", ctrlKey: false, repeat: false });
    const repeat = press({ key: "Enter", ctrlKey: false, repeat: true });

    expect(runs.count).toBe(1);
    expect(repeat.defaultPrevented).toBe(true);
    expect(sources).toEqual([]);
  });

  it("runs the row once and swallows the repeats of Mod-Enter, without steering", () => {
    const runs = { count: 0 };
    const { sources, press } = openWithActionRow(runs);

    press({ key: "Enter", ctrlKey: true, repeat: false });
    const repeat = press({ key: "Enter", ctrlKey: true, repeat: true });

    expect(runs.count).toBe(1);
    expect(repeat.defaultPrevented).toBe(true);
    expect(sources).toEqual([]);
  });

  it("leaves the repeats of another key alone", () => {
    const runs = { count: 0 };
    const { press } = openWithActionRow(runs);

    press({ key: "Enter", ctrlKey: false, repeat: false });
    const other = press({ key: "Tab", ctrlKey: false, repeat: true });

    expect(other.defaultPrevented).toBe(false);
  });
});

describe("ChatListKeymap on a mobile-width viewport", () => {
  const originalInnerWidth = window.innerWidth;
  const originalMatchMedia = window.matchMedia;

  function setInnerWidth(value: number) {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value,
    });
  }

  /**
   * The global shim answers width queries from `innerWidth` and every other
   * query `false` - the fine-pointer arm. This flips the pointer query alone.
   */
  function setCoarsePointer(coarse: boolean) {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => {
        const base = originalMatchMedia.call(window, query);
        if (query !== "(pointer: coarse)") return base;
        return { ...base, matches: coarse, media: query };
      },
    });
  }

  afterEach(() => {
    setInnerWidth(originalInnerWidth);
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    setPhoneLayoutOnly(false);
  });

  it("plain Enter inserts a newline instead of submitting on a touch phone", () => {
    setInnerWidth(390);
    setCoarsePointer(true);
    const sources: ChatComposerSubmitSource[] = [];
    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore: createComposerPickerStore(),
    });
    editor.commands.insertContent("hello");

    expect(editor.commands.keyboardShortcut("Enter")).toBe(true);
    expect(sources).toEqual([]);
    // splitBlock: the one paragraph became two — the visible newline.
    expect(editor.state.doc.childCount).toBe(2);
  });

  it("plain Enter still submits in a narrow window driven by a fine pointer", () => {
    // Desktop app zoomed to 150%: a ~960px window exposes ~640 CSS px, under
    // the 768 breakpoint, yet the user has a physical keyboard and a mouse.
    setInnerWidth(640);
    setCoarsePointer(false);
    const sources: ChatComposerSubmitSource[] = [];
    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore: createComposerPickerStore(),
    });
    editor.commands.insertContent("hello");

    expect(editor.commands.keyboardShortcut("Enter")).toBe(true);
    expect(sources).toEqual(["enter"]);
    expect(editor.state.doc.childCount).toBe(1);
  });

  it("plain Enter inserts a newline in the installed phone-only app whatever the pointer", () => {
    setInnerWidth(1024);
    setCoarsePointer(false);
    setPhoneLayoutOnly(true);
    const sources: ChatComposerSubmitSource[] = [];
    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore: createComposerPickerStore(),
    });
    editor.commands.insertContent("hello");

    expect(editor.commands.keyboardShortcut("Enter")).toBe(true);
    expect(sources).toEqual([]);
    expect(editor.state.doc.childCount).toBe(2);
  });

  it("plain Enter submits on a wide touch viewport", () => {
    setInnerWidth(1024);
    setCoarsePointer(true);
    const sources: ChatComposerSubmitSource[] = [];
    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore: createComposerPickerStore(),
    });
    editor.commands.insertContent("hello");

    expect(editor.commands.keyboardShortcut("Enter")).toBe(true);
    expect(sources).toEqual(["enter"]);
  });

  it("Mod-Enter still submits (hardware keyboard on a narrow window)", () => {
    setInnerWidth(390);
    const sources: ChatComposerSubmitSource[] = [];
    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore: createComposerPickerStore(),
    });
    editor.commands.insertContent("steer me");

    expect(editor.commands.keyboardShortcut("Mod-Enter")).toBe(true);
    expect(sources).toEqual(["mod-enter"]);
  });

  it("Enter with an open picker still commits the highlighted item", () => {
    setInnerWidth(390);
    const sources: ChatComposerSubmitSource[] = [];
    const commit = vi.fn();
    const pickerStore = createComposerPickerStore();
    const { editor } = makeEditor({
      onSubmit: (source) => {
        sources.push(source);
      },
      pickerStore,
    });
    editor.commands.insertContent("/te");
    pickerStore.getState().openPicker({
      sessionId: 1,
      kind: "slash",
      slashScope: "all",
      slashTrigger: "/",
      range: { from: 1, to: 2 },
      query: "te",
      commit,
      dismiss: null,
      focusEditor: null,
      clientRect: null,
    });
    pickerStore.getState().setItems({
      sessionId: 1,
      kind: "slash",
      query: "te",
      slashScope: "all",
      step: ROOT_MENTION_STEP,
      items: [slashPickerItem()],
      loading: false,
      loadFailed: false,
      retryLoad: null,
    });

    expect(editor.commands.keyboardShortcut("Enter")).toBe(true);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(sources).toEqual([]);
  });
});

function slashCommand(name: string): {
  readonly harnessId: "claude";
  readonly name: string;
  readonly description: string;
  readonly argumentHint: null;
  readonly kind: "slash-command";
  readonly metadata: Record<string, never>;
  readonly source: "provider";
  readonly preview: {
    readonly kind: "text";
    readonly primary: string;
    readonly secondary: null;
    readonly mono: false;
  };
} {
  return {
    harnessId: "claude",
    name,
    description: `${name} command`,
    argumentHint: null,
    kind: "slash-command",
    metadata: {},
    source: "provider",
    preview: {
      kind: "text",
      primary: `${name} command`,
      secondary: null,
      mono: false,
    },
  };
}

function slashPickerItem(): {
  readonly id: string;
  readonly kind: "slash";
  readonly command: {
    readonly harnessId: "claude";
    readonly name: string;
    readonly description: string;
    readonly argumentHint: null;
    readonly kind: "slash-command";
    readonly metadata: Record<string, never>;
    readonly source: "provider";
    readonly preview: {
      readonly kind: "text";
      readonly primary: string;
      readonly secondary: null;
      readonly mono: false;
    };
  };
  readonly disabledReason: null;
} {
  return {
    id: "slash-test",
    kind: "slash",
    command: slashCommand("test"),
    disabledReason: null,
  };
}

function disabledSlashPickerItem(): {
  readonly id: string;
  readonly kind: "slash";
  readonly command: {
    readonly harnessId: "claude";
    readonly name: string;
    readonly description: string;
    readonly argumentHint: null;
    readonly kind: "slash-command";
    readonly metadata: Record<string, never>;
    readonly source: "provider";
    readonly preview: {
      readonly kind: "text";
      readonly primary: string;
      readonly secondary: null;
      readonly mono: false;
    };
  };
  readonly disabledReason: string;
} {
  return {
    id: "slash-disabled",
    kind: "slash",
    command: slashCommand("plan"),
    disabledReason: "This command is only allowed at the start of the message",
  };
}

function makeEditor(input: {
  readonly onSubmit: (source: ChatComposerSubmitSource) => void;
  readonly pickerStore: ComposerPickerStore;
}): { readonly editor: Editor } {
  const element = document.createElement("div");
  document.body.appendChild(element);
  elements.push(element);
  const editor = new Editor({
    element,
    extensions: buildComposerExtensions({
      pickerStore: input.pickerStore,
      getPlaceholder: () => "test",
      onSubmit: {
        current: input.onSubmit,
      },
      slashProviderId: "claude",
      getHasPastedImageBytes: () => null,
      getIngestPastedComposerImages: () => null,
    }),
    content: { type: "doc", content: [{ type: "paragraph" }] },
  });
  editors.push(editor);
  return { editor };
}
