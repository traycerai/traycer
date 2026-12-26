import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Editor } from "@tiptap/core";
import { EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { artifactLinkExtension } from "@/editor-core/artifact-document-bundle";
import { ArtifactToolbar } from "../artifact-toolbar";
import { showArtifactToolbar } from "../artifact-toolbar-position";
import { TooltipProvider } from "@/components/ui/tooltip";

const editors: Editor[] = [];
const resizeObservers: ControlledResizeObserver[] = [];

class ControlledResizeObserver implements ResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {
    resizeObservers.push(this);
  }

  observe(_target: Element): void {}

  unobserve(_target: Element): void {}

  disconnect(): void {}

  fire(): void {
    this.callback([], this);
  }
}

function makeEditor(): Editor {
  const editor = new Editor({
    extensions: [StarterKit.configure({ link: false }), artifactLinkExtension],
    content: "<p>bold text</p>",
  });
  editors.push(editor);
  return editor;
}

function DetachableEditorHarness(props: { readonly editor: Editor }) {
  const [contentAttached, setContentAttached] = useState(true);
  const [scrollTarget, setScrollTarget] = useState<HTMLElement | null>(null);
  return (
    <>
      <div ref={setScrollTarget} data-testid="toolbar-scroll-target">
        {contentAttached ? <EditorContent editor={props.editor} /> : null}
      </div>
      <ArtifactToolbar
        editor={props.editor}
        className={undefined}
        scrollTarget={scrollTarget}
        commentAction={null}
        sendToAction={null}
        suppressBubbleMenu={false}
        dock={null}
      />
      <button type="button" onClick={() => setContentAttached(false)}>
        Detach EditorContent
      </button>
      <button type="button" onClick={() => setContentAttached(true)}>
        Reattach EditorContent
      </button>
    </>
  );
}

afterEach(() => {
  cleanup();
  editors.splice(0).forEach((editor) => editor.destroy());
  resizeObservers.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function revealCompactToolbar(): Promise<void> {
  const toolbar = await screen.findByRole("toolbar", {
    name: "Editor formatting",
    hidden: true,
  });
  const toolbarWrapper = toolbar.parentElement;
  if (toolbarWrapper === null) throw new Error("Expected toolbar wrapper");
  // JSDOM cannot position the selection bubble. Allow clicks on its real trigger.
  toolbarWrapper.style.visibility = "visible";
  await waitFor(() => expect(resizeObservers.length).toBeGreaterThan(0));
  act(() => {
    for (const observer of resizeObservers) observer.fire();
  });
}

describe("toolbar Radix state across EditorContent detach", () => {
  it("closes the compact formatting menu on detach and keeps it closed on reattach", async () => {
    resizeObservers.length = 0;
    vi.stubGlobal("ResizeObserver", ControlledResizeObserver);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.getAttribute("role") === "toolbar" ? 600 : 0;
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.dataset.testid === "toolbar-scroll-target" ? 80 : 0;
      },
    );
    const editor = makeEditor();
    const user = userEvent.setup();
    render(
      <TooltipProvider delayDuration={0}>
        <DetachableEditorHarness editor={editor} />
      </TooltipProvider>,
    );

    act(() => {
      editor.commands.setTextSelection({ from: 1, to: 5 });
    });
    await revealCompactToolbar();
    const formattingTrigger = await screen.findByRole("button", {
      name: "Formatting",
    });
    expect(formattingTrigger.getAttribute("aria-expanded")).toBe("false");

    await user.click(formattingTrigger);
    expect(formattingTrigger.getAttribute("aria-expanded")).toBe("true");
    await screen.findByRole("menu", { hidden: true });

    fireEvent.click(
      screen.getByRole("button", { name: "Detach EditorContent" }),
    );
    await waitFor(() => expect(editor.view.dom.isConnected).toBe(false));
    await waitFor(() => {
      if (formattingTrigger.isConnected) {
        expect(formattingTrigger.getAttribute("aria-expanded")).toBe("false");
      }
      expect(screen.queryByRole("menu", { hidden: true })).toBeNull();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Reattach EditorContent" }),
    );
    await waitFor(() => expect(editor.view.dom.isConnected).toBe(true));
    act(() => {
      showArtifactToolbar(editor);
    });
    await revealCompactToolbar();
    const reattachedTrigger = await screen.findByRole("button", {
      name: "Formatting",
    });
    expect(reattachedTrigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu", { hidden: true })).toBeNull();

    await user.click(reattachedTrigger);
    expect(reattachedTrigger.getAttribute("aria-expanded")).toBe("true");
    await screen.findByRole("menu", { hidden: true });
  });
});
