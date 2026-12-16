import { useEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { EditorContent, EditorContext } from "@tiptap/react";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import {
  ArtifactToolbar,
  buildArtifactExtensions,
  deriveCollabUser,
} from "@/editor-core";

/**
 * What the host draws for Send to: the bar only hands it the element its list
 * must open inside.
 */
const HOST_SEND_TO = "Host Send to";
const hostSendToAction = {
  render: (): ReactNode => <button type="button">{HOST_SEND_TO}</button>,
};

function mountToolbarEditor(): Editor {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const awareness = new Awareness(doc);
  const user = deriveCollabUser({ userName: "T", email: "t@x.io" });
  return new Editor({
    extensions: buildArtifactExtensions({
      doc,
      fragment,
      awareness,
      user,
      onCommentShortcut: null,
      placeholderText: "Start writing…",
      titlePlaceholderText: "Untitled",
    }),
  });
}

/**
 * `BubbleMenu` only mounts its children when the editor has a non-empty
 * selection. Wait for the popover to attach before asserting on contents.
 */
async function revealBubbleMenu(): Promise<void> {
  await waitFor(
    () => {
      if (screen.queryByRole("toolbar", { hidden: true }) === null) {
        throw new Error("bubble menu not shown yet");
      }
    },
    { timeout: 1000 },
  );
}

/**
 * The bubble menu's floating wrapper sits under an ancestor the accessible
 * name algorithm treats as hidden (the existing `artifact-toolbar.test.tsx`
 * suite works around the same thing), so `getByRole(..., { name })` can never
 * match a button in here - accessible-name computation returns "" under a
 * hidden ancestor regardless of `hidden: true`, which only widens which
 * elements the query itself is willing to consider. Read the visible label
 * straight off each button instead: `aria-label` when the button sets one
 * (the icon-only formatting toggles), else its own text content (the labeled
 * action buttons).
 */
function toolbarButtons(
  toolbar: HTMLElement,
): ReadonlyArray<{ readonly element: HTMLElement; readonly name: string }> {
  return within(toolbar)
    .getAllByRole("button", { hidden: true })
    .map((element) => ({
      element,
      name: element.getAttribute("aria-label") ?? element.textContent,
    }));
}

function findButton(toolbar: HTMLElement, name: string): HTMLElement {
  const found = toolbarButtons(toolbar).find((button) => button.name === name);
  if (found === undefined) {
    throw new Error(`no toolbar button named "${name}"`);
  }
  return found.element;
}

/**
 * jsdom has no layout, so every width reads zero. Stub them keyed off a marker
 * on the scroll container and the toolbar's own `role`, so the bar's width
 * and the tile's are whatever the test says.
 */
function stubLayout(widths: { readonly bar: number; readonly tile: number }) {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      if (this.getAttribute("role") === "toolbar") return widths.bar;
      return this.dataset.testScroll === "true" ? widths.tile : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.dataset.testScroll === "true" ? widths.tile : 0;
    },
  );
  class StubResizeObserver {
    private readonly cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe(target: Element): void {
      // `useCompactToolbar` ignores the entries and re-reads the elements,
      // so an empty batch is a faithful notification - and avoids inventing
      // a `ResizeObserverEntry` the repo's type rules would not allow.
      void target;
      this.cb([], this);
    }
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
}

/** The bar for `editor` inside a tile whose scroll container is returned. */
function mountBarInTile(editor: Editor): HTMLElement {
  const tile = document.createElement("div");
  tile.dataset.testScroll = "true";
  document.body.append(tile);
  render(
    <EditorContext.Provider value={{ editor }}>
      <EditorContent editor={editor} />
      <ArtifactToolbar
        editor={editor}
        className={undefined}
        scrollTarget={tile}
        commentAction={{ onStart: () => {} }}
        sendToAction={hostSendToAction}
        suppressBubbleMenu={false}
      />
    </EditorContext.Provider>,
    { container: tile },
  );
  return tile;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // `restoreAllMocks` does not undo `stubGlobal`, and the layout getters above
  // are spies precisely so a test that fails early still gives jsdom its own
  // accessors back rather than leaving the rest of the file measuring wrong.
  vi.unstubAllGlobals();
});

describe("ArtifactToolbar actions", () => {
  it("draws Comment and the host's Send to side by side when both are given", async () => {
    const editor = mountToolbarEditor();
    editor.commands.setContent("hello world");
    editor.commands.selectAll();
    render(
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
        <ArtifactToolbar
          editor={editor}
          className={undefined}
          scrollTarget={null}
          commentAction={{ onStart: () => {} }}
          sendToAction={hostSendToAction}
          suppressBubbleMenu={false}
        />
      </EditorContext.Provider>,
    );
    await revealBubbleMenu();
    const toolbar = screen.getByRole("toolbar", { hidden: true });
    const names = toolbarButtons(toolbar).map((button) => button.name);

    expect(names).toContain("Comment");
    expect(names).toContain(HOST_SEND_TO);
    editor.destroy();
  });

  it("mounts the host's Send to when text is selected and unmounts it when the selection collapses", async () => {
    const lifecycle: string[] = [];
    let givenContainer: HTMLElement | null = null;
    function SendToProbe(): ReactNode {
      useEffect(() => {
        lifecycle.push("mounted");
        return () => {
          lifecycle.push("unmounted");
        };
      }, []);
      return <button type="button">{HOST_SEND_TO}</button>;
    }
    const editor = mountToolbarEditor();
    editor.commands.setContent("hello world");
    editor.commands.setTextSelection(1);
    render(
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
        <ArtifactToolbar
          editor={editor}
          className={undefined}
          scrollTarget={null}
          commentAction={null}
          sendToAction={{
            render: (menuContainer) => {
              givenContainer = menuContainer;
              return <SendToProbe />;
            },
          }}
          suppressBubbleMenu={false}
        />
      </EditorContext.Provider>,
    );
    // The bar stays mounted for the editor's life and the host's button reads
    // the task's chats, so it is not there until something is selected.
    expect(lifecycle).toEqual([]);

    act(() => {
      editor.commands.selectAll();
    });
    await revealBubbleMenu();
    await waitFor(() => {
      expect(lifecycle).toEqual(["mounted"]);
    });
    // The list opens inside the bar, so the host is handed the bar itself.
    expect(givenContainer).toBe(screen.getByRole("toolbar", { hidden: true }));

    act(() => {
      editor.commands.setTextSelection(1);
    });
    await waitFor(() => {
      expect(lifecycle).toEqual(["mounted", "unmounted"]);
    });
    editor.destroy();
  });

  it("hides formatting for a non-editable editor but still shows both actions", async () => {
    const editor = mountToolbarEditor();
    editor.setEditable(false);
    editor.commands.setContent("hello world");
    editor.commands.selectAll();
    render(
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
        <ArtifactToolbar
          editor={editor}
          className={undefined}
          scrollTarget={null}
          commentAction={{ onStart: () => {} }}
          sendToAction={hostSendToAction}
          suppressBubbleMenu={false}
        />
      </EditorContext.Provider>,
    );
    // The bubble menu attaches its children during the plugin update cycle, so
    // query only after it has been through one.
    await revealBubbleMenu();

    const toolbar = screen.getByRole("toolbar", { hidden: true });
    const names = toolbarButtons(toolbar).map((button) => button.name);

    expect(names).not.toContain("Bold");
    expect(names).toContain("Comment");
    expect(names).toContain(HOST_SEND_TO);
    editor.destroy();
  });

  it("renders actions only for a selection inside a code block", async () => {
    const editor = mountToolbarEditor();
    const text = "const x = 1;";
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "codeBlock",
          content: [{ type: "text", text }],
        },
      ],
    });
    editor.commands.setTextSelection({ from: 1, to: 1 + text.length });
    render(
      <EditorContext.Provider value={{ editor }}>
        <EditorContent editor={editor} />
        <ArtifactToolbar
          editor={editor}
          className={undefined}
          scrollTarget={null}
          commentAction={{ onStart: () => {} }}
          sendToAction={hostSendToAction}
          suppressBubbleMenu={false}
        />
      </EditorContext.Provider>,
    );
    await revealBubbleMenu();
    const toolbar = screen.getByRole("toolbar", { hidden: true });
    const names = toolbarButtons(toolbar).map((button) => button.name);

    expect(names).not.toContain("Bold");
    expect(names).toContain("Comment");
    expect(names).toContain(HOST_SEND_TO);
    editor.destroy();
  });

  it("folds formatting into a Formatting overflow trigger when the tile is too narrow", async () => {
    // A full bar wider than the tile folds.
    stubLayout({ bar: 400, tile: 60 });
    const editor = mountToolbarEditor();
    editor.commands.setContent("hello world");
    editor.commands.selectAll();
    const scrollTarget = mountBarInTile(editor);
    await revealBubbleMenu();

    await waitFor(() => {
      const toolbar = screen.getByRole("toolbar", { hidden: true });
      expect(toolbar.getAttribute("data-compact")).toBe("true");
    });
    const toolbar = screen.getByRole("toolbar", { hidden: true });
    const names = toolbarButtons(toolbar).map((button) => button.name);

    expect(names).not.toContain("Bold");
    expect(names).toContain("Formatting");

    // The trigger is a `ToolbarActionButton` under `asChild`, so Radix merges
    // its handlers and ref into that component and the component spreads them
    // onto the real <button>. Opening the menu here is what proves the
    // composition survives the tooltip wrapper: a trigger that never received
    // Radix's props would sit inert and this would find no items.
    fireEvent.pointerDown(
      findButton(toolbar, "Formatting"),
      new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
    );
    const menu = await screen.findByRole("menu", { hidden: true });
    const items = within(menu)
      .getAllByRole("menuitem", { hidden: true })
      .map((item) => item.textContent);
    expect(items).toContain("Bold");
    expect(items).toContain("Code block");

    editor.destroy();
    scrollTarget.remove();
  });

  describe("on a tile too narrow for the bar", () => {
    const EDGE_INSET_PX = 16;
    const TILE_PX = 200;

    async function barOnNarrowTile(editor: Editor): Promise<HTMLElement> {
      stubLayout({ bar: 400, tile: TILE_PX });
      mountBarInTile(editor);
      await revealBubbleMenu();
      return screen.getByRole("toolbar", { hidden: true });
    }

    it("holds a folded bar to the tile's width less its edge insets, with Send to in the actions group", async () => {
      const editor = mountToolbarEditor();
      editor.commands.setContent("hello world");
      editor.commands.selectAll();
      const toolbar = await barOnNarrowTile(editor);

      await waitFor(() => {
        expect(toolbar.getAttribute("data-compact")).toBe("true");
      });
      expect(toolbar.style.maxWidth).toBe(`${TILE_PX - EDGE_INSET_PX * 2}px`);
      // The group the bar lets give up width, so the name shortens in it.
      expect(
        toolbar
          .querySelector('[data-group="actions"]')
          ?.contains(findButton(toolbar, HOST_SEND_TO)),
      ).toBe(true);
      editor.destroy();
    });

    it("does not hold a bar that has not folded, so the fold measures its full width", async () => {
      stubLayout({ bar: 400, tile: 600 });
      const editor = mountToolbarEditor();
      editor.commands.setContent("hello world");
      editor.commands.selectAll();
      mountBarInTile(editor);
      await revealBubbleMenu();

      const toolbar = screen.getByRole("toolbar", { hidden: true });
      expect(toolbar.getAttribute("data-compact")).toBe("false");
      expect(toolbar.style.maxWidth).toBe("");
      editor.destroy();
    });

    it("holds the bar of a viewer, which has no formatting to fold", async () => {
      const editor = mountToolbarEditor();
      editor.setEditable(false);
      editor.commands.setContent("hello world");
      editor.commands.selectAll();
      const toolbar = await barOnNarrowTile(editor);

      expect(toolbar.getAttribute("data-compact")).toBe("false");
      await waitFor(() => {
        expect(toolbar.style.maxWidth).toBe(`${TILE_PX - EDGE_INSET_PX * 2}px`);
      });
      editor.destroy();
    });

    it("holds the bar over a selection inside a code block, which has no formatting either", async () => {
      const editor = mountToolbarEditor();
      const text = "const x = 1;";
      editor.commands.setContent({
        type: "doc",
        content: [{ type: "codeBlock", content: [{ type: "text", text }] }],
      });
      editor.commands.setTextSelection({ from: 1, to: 1 + text.length });
      const toolbar = await barOnNarrowTile(editor);

      await waitFor(() => {
        expect(toolbar.style.maxWidth).toBe(`${TILE_PX - EDGE_INSET_PX * 2}px`);
      });
      editor.destroy();
    });
  });
});
