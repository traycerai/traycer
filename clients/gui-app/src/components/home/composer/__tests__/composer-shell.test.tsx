import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { setWebApp } from "@/lib/mobile-app";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  use,
  useCallback,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { isMac } from "@/lib/keybindings/platform";
import type { ComposerExpansion } from "@/components/home/composer/composer-shell";
import { ComposerShell } from "../composer-shell";
import { ComposerFocusLayoutContext } from "../composer-focus-layout-context";
import {
  ComposerTopJoinContext,
  type ComposerTopJoin,
} from "../composer-top-join-context";
import type { FileTransferDragOverlayVariant } from "@/lib/files/file-transfer-paths";

afterEach(cleanup);

// jsdom does not implement `setPointerCapture`, and the grabber calls it on
// every press. Stub it per test and restore the exact original descriptor.
const originalSetPointerCapture = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "setPointerCapture",
);
beforeEach(() => {
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  if (originalSetPointerCapture === undefined) {
    Reflect.deleteProperty(HTMLElement.prototype, "setPointerCapture");
  } else {
    Object.defineProperty(
      HTMLElement.prototype,
      "setPointerCapture",
      originalSetPointerCapture,
    );
  }
});

// The layout signal, faked per test. Real module spread back in so everything
// else it exports keeps working. Mirrors the mocking approach used in
// chat-tile-lower-surfaces-agent-stop-host-routing.test.tsx.
const viewportMock = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: (): boolean => viewportMock.phone,
}));

function renderComposerShell(
  variant: FileTransferDragOverlayVariant,
  utilityRail: ReactNode,
  attachmentsStrip: ReactNode,
  expansion: ComposerExpansion | null,
): void {
  render(
    <ComposerShell
      pickerStore={createComposerPickerStore()}
      onDragOver={() => undefined}
      onDrop={() => undefined}
      onDragEnter={() => undefined}
      onDragLeave={() => undefined}
      dragOverlayVariant={variant}
      utilityRail={utilityRail}
      attachmentsStrip={attachmentsStrip}
      editor={<div data-testid="composer-editor" />}
      toolbar={<div />}
      expansion={expansion}
    />,
  );
}

describe("ComposerShell file-drop overlay", () => {
  it("keeps the existing image copy", () => {
    renderComposerShell("images", null, null, null);

    expect(screen.getByText("Drop image to attach")).not.toBeNull();
    expect(screen.getByText("PNG, JPG, GIF up to 5MB")).not.toBeNull();
  });

  it("describes path insertion for non-image drags", () => {
    renderComposerShell("paths", null, null, null);

    expect(screen.getByText("Drop to insert file path")).not.toBeNull();
    expect(
      screen.getByText("Path will be inserted in the message"),
    ).not.toBeNull();
  });

  it("describes both outcomes for mixed drags", () => {
    renderComposerShell("mixed", null, null, null);

    expect(
      screen.getByText("Drop to attach images and insert file paths"),
    ).not.toBeNull();
    expect(
      screen.getByText("Images attach; file paths are inserted"),
    ).not.toBeNull();
  });

  it("describes the upload for non-image drags onto a chat on another computer", () => {
    renderComposerShell("files", null, null, null);

    expect(screen.getByText("Drop to attach files")).not.toBeNull();
    expect(screen.getByText("Files up to 64.0 MiB")).not.toBeNull();
  });

  it("describes both uploads for mixed drags onto a chat on another computer", () => {
    renderComposerShell("imagesAndFiles", null, null, null);

    expect(screen.getByText("Drop to attach images and files")).not.toBeNull();
    expect(screen.getByText("Files up to 64.0 MiB")).not.toBeNull();
  });

  it("places attachments in their own row before the editor", () => {
    renderComposerShell(
      "images",
      null,
      <div data-testid="composer-attachments">Images</div>,
      null,
    );

    const attachments = screen.getByTestId("composer-attachments");
    const editor = screen.getByTestId("composer-editor");
    const editorFrame = editor.closest("[data-composer-editor-frame]");
    const attachmentRail = attachments.closest(
      "[data-composer-attachment-rail]",
    );
    expect(attachments.compareDocumentPosition(editor)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(attachmentRail?.parentElement).toBe(editorFrame);
    expect(attachmentRail?.nextElementSibling).toBe(editor);
  });

  it("collapses the attachment rail when there are no attachments", () => {
    renderComposerShell("images", null, null, null);

    const editor = screen.getByTestId("composer-editor");
    const attachmentRail = editor.previousElementSibling;

    expect(attachmentRail?.hasAttribute("data-composer-attachment-rail")).toBe(
      true,
    );
    expect(attachmentRail?.className).toContain("empty:hidden");
    expect(attachmentRail?.childElementCount).toBe(0);
  });

  it("anchors utility chrome above layout flow regardless of attachments", () => {
    renderComposerShell(
      "images",
      <div data-testid="composer-utility">Drafts 2</div>,
      <div data-testid="composer-attachments">Images</div>,
      null,
    );

    const utility = screen.getByTestId("composer-utility");
    const overlay = utility.closest("[data-composer-utility-overlay]");
    const shell = utility.closest("[data-composer-shell]");
    const attachmentRail = screen
      .getByTestId("composer-attachments")
      .closest("[data-composer-attachment-rail]");

    expect(overlay?.className).toContain("absolute");
    expect(overlay?.className).toContain("right-3");
    expect(overlay?.className).toContain("-translate-y-1/2");
    expect(overlay?.parentElement).toBe(shell);
    expect(attachmentRail?.contains(utility)).toBe(false);
  });
});

function makeExpansion(expanded: boolean): ComposerExpansion {
  return { expanded, onExpandedChange: vi.fn() };
}

/**
 * Splits a `className` into its space-separated tokens so a bare utility
 * (`hidden`) can be told apart from a modifier that merely contains its name
 * as a substring (`empty:hidden`).
 */
function classTokens(element: Element | null): ReadonlyArray<string> {
  return (element?.className ?? "")
    .split(/\s+/)
    .filter((token) => token !== "");
}

function grabber(): Element | null {
  return document.querySelector("[data-composer-grabber]");
}

function grabberOrThrow(): Element {
  const element = grabber();
  if (element === null) throw new Error("grabber missing");
  return element;
}

function pull(zone: Element, fromY: number, toY: number): void {
  fireEvent.pointerDown(zone, { clientY: fromY, pointerId: 1 });
  fireEvent.pointerMove(zone, { clientY: toY, pointerId: 1 });
  fireEvent.pointerUp(zone, { clientY: toY, pointerId: 1 });
}

const FITTING_EDITOR = (
  <div data-testid="composer-editor" data-composer-editor="" />
);

/**
 * An editor whose content is taller than its box, the way a capped
 * ProseMirror editor reads once a draft outgrows it. jsdom lays nothing out,
 * so the two heights are pinned on the element itself, before the frame's
 * own ref runs (a child's ref callback fires first).
 */
function OverflowingEditor(): ReactNode {
  const ref = useCallback((element: HTMLDivElement | null) => {
    if (element === null) return;
    Object.defineProperty(element, "scrollHeight", { value: 200 });
    Object.defineProperty(element, "clientHeight", { value: 100 });
  }, []);
  return (
    <div ref={ref} data-testid="composer-editor" data-composer-editor="" />
  );
}

function bar(): Element | null {
  return document.querySelector("[data-composer-grabber-bar]");
}

const PICKER_STORE = createComposerPickerStore();

function shellWith(
  expansion: ComposerExpansion | null,
  editor: ReactNode,
): ReactNode {
  return (
    <ComposerShell
      pickerStore={PICKER_STORE}
      onDragOver={() => undefined}
      onDrop={() => undefined}
      onDragEnter={() => undefined}
      onDragLeave={() => undefined}
      dragOverlayVariant="images"
      utilityRail={null}
      attachmentsStrip={null}
      editor={editor}
      toolbar={<div />}
      expansion={expansion}
    />
  );
}

function renderShellWithEditor(
  expansion: ComposerExpansion | null,
  editor: ReactNode,
): void {
  render(shellWith(expansion, editor));
}

describe("ComposerShell phone expansion", () => {
  afterEach(() => {
    viewportMock.phone = false;
  });

  it("renders no pull zone on a desktop viewport", () => {
    viewportMock.phone = false;
    renderShellWithEditor(makeExpansion(false), FITTING_EDITOR);

    expect(grabber()).toBeNull();
  });

  it("renders no grabber and no hidden button on a phone viewport when expansion is null", () => {
    viewportMock.phone = true;
    renderShellWithEditor(null, FITTING_EDITOR);

    expect(grabber()).toBeNull();
    expect(screen.queryByRole("button", { name: /composer/i })).toBeNull();
  });

  it("offers the pull zone on a phone whatever the draft's size, drawing nothing while the draft fits", () => {
    viewportMock.phone = true;
    renderShellWithEditor(makeExpansion(false), FITTING_EDITOR);

    const zone = grabber();
    expect(zone).not.toBeNull();
    expect(zone?.getAttribute("aria-hidden")).toBe("true");
    expect(zone?.childElementCount).toBe(0);
    // Inside the card's top padding only: nothing above the card, where a
    // scroll of the chat starts.
    expect(classTokens(zone)).toContain("top-0");
    const button = screen.getByRole("button", { name: "Expand composer" });
    expect(classTokens(button)).toContain("sr-only");
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("draws the bar on the zone once the draft outgrows its box", () => {
    viewportMock.phone = true;
    renderShellWithEditor(makeExpansion(false), <OverflowingEditor />);

    expect(bar()).not.toBeNull();
    expect(grabberOrThrow().contains(bar())).toBe(true);
  });

  it("notices an editor that mounts after the frame", async () => {
    viewportMock.phone = true;
    const expansion = makeExpansion(false);
    // The prompt editor renders nothing until its deferred instance exists.
    const view = render(shellWith(expansion, null));
    expect(bar()).toBeNull();

    view.rerender(shellWith(expansion, <OverflowingEditor />));

    await waitFor(() => {
      expect(bar()).not.toBeNull();
    });
  });

  it("draws the bar on the open sheet whatever the draft's size, as the way back", () => {
    viewportMock.phone = true;
    renderShellWithEditor(makeExpansion(true), FITTING_EDITOR);

    expect(bar()).not.toBeNull();
  });

  it("toggles the sheet from the hidden button, which stays mounted across the collapse", () => {
    viewportMock.phone = true;
    const expansion = makeExpansion(true);
    const view = render(shellWith(expansion, FITTING_EDITOR));
    const button = screen.getByRole("button", { name: "Collapse composer" });
    button.focus();

    fireEvent.click(button);
    expect(expansion.onExpandedChange).toHaveBeenCalledWith(false);

    // The owner collapses; the button is the same element, still focused.
    view.rerender(shellWith(makeExpansion(false), FITTING_EDITOR));
    expect(screen.getByRole("button", { name: "Expand composer" })).toBe(
      button,
    );
    expect(document.activeElement).toBe(button);
  });

  it("opens the sheet on a pull up past the threshold, once", () => {
    viewportMock.phone = true;
    const expansion = makeExpansion(false);
    renderShellWithEditor(expansion, FITTING_EDITOR);
    const zone = grabberOrThrow();

    fireEvent.pointerDown(zone, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(zone, { clientY: 76, pointerId: 1 });
    fireEvent.pointerMove(zone, { clientY: 40, pointerId: 1 });
    fireEvent.pointerUp(zone, { clientY: 40, pointerId: 1 });

    expect(expansion.onExpandedChange).toHaveBeenCalledTimes(1);
    expect(expansion.onExpandedChange).toHaveBeenCalledWith(true);
  });

  it("lifts the card on a short pull up, then settles it shut again", () => {
    viewportMock.phone = true;
    vi.useFakeTimers();
    const expansion = makeExpansion(false);
    renderShellWithEditor(expansion, FITTING_EDITOR);
    const zone = grabberOrThrow();

    // 30px was enough to open before; a scroll of the chat starting on the
    // card's edge travels that far.
    pull(zone, 100, 70);
    expect(expansion.onExpandedChange).toHaveBeenCalledTimes(1);
    expect(expansion.onExpandedChange).toHaveBeenCalledWith(true);

    vi.advanceTimersByTime(200);
    expect(expansion.onExpandedChange).toHaveBeenCalledTimes(2);
    expect(expansion.onExpandedChange).toHaveBeenLastCalledWith(false);
    vi.useRealTimers();
  });

  it("closes the sheet on a pull down past the threshold while expanded", () => {
    viewportMock.phone = true;
    vi.useFakeTimers();
    const expansion = makeExpansion(true);
    renderShellWithEditor(expansion, FITTING_EDITOR);

    pull(grabberOrThrow(), 100, 130);
    expect(expansion.onExpandedChange).not.toHaveBeenCalled();

    vi.advanceTimersByTime(200);
    expect(expansion.onExpandedChange).toHaveBeenCalledTimes(1);
    expect(expansion.onExpandedChange).toHaveBeenCalledWith(false);
    vi.useRealTimers();
  });

  it("ignores a press while the sheet is still settling shut", () => {
    viewportMock.phone = true;
    vi.useFakeTimers();
    const expansion = makeExpansion(true);
    renderShellWithEditor(expansion, FITTING_EDITOR);
    const zone = grabberOrThrow();

    pull(zone, 100, 130);
    pull(zone, 100, 60);

    // The second pull moved nothing: the top still rests on the card's place.
    expect(
      zone.parentElement?.style.getPropertyValue("--composer-sheet-top"),
    ).toBe("0px");
    vi.advanceTimersByTime(200);
    expect(expansion.onExpandedChange).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("holds the sheet's top under the finger while the pull lasts", () => {
    viewportMock.phone = true;
    const expansion = makeExpansion(true);
    renderShellWithEditor(expansion, FITTING_EDITOR);
    const zone = grabberOrThrow();
    const sheet = zone.parentElement;
    if (sheet === null) throw new Error("sheet missing");

    fireEvent.pointerDown(zone, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(zone, { clientY: 60, pointerId: 1 });
    expect(sheet.hasAttribute("data-composer-pulling")).toBe(true);
    expect(sheet.style.getPropertyValue("--composer-sheet-top")).not.toBe("");

    fireEvent.pointerUp(zone, { clientY: 60, pointerId: 1 });
    expect(sheet.hasAttribute("data-composer-pulling")).toBe(false);
    expect(sheet.style.getPropertyValue("--composer-sheet-top")).toBe("");
    expect(expansion.onExpandedChange).not.toHaveBeenCalled();
  });

  it("does nothing on a tap or a short wobble", () => {
    viewportMock.phone = true;
    const expansion = makeExpansion(false);
    renderShellWithEditor(expansion, FITTING_EDITOR);
    const zone = grabberOrThrow();

    pull(zone, 100, 100);
    pull(zone, 100, 95);
    fireEvent.click(zone);

    expect(expansion.onExpandedChange).not.toHaveBeenCalled();
  });

  it("ignores a pull in the direction the sheet already is", () => {
    viewportMock.phone = true;
    const expansion = makeExpansion(false);
    renderShellWithEditor(expansion, FITTING_EDITOR);

    pull(grabberOrThrow(), 100, 160);

    expect(expansion.onExpandedChange).not.toHaveBeenCalled();
  });

  it("keeps the press from moving focus off the editor", () => {
    viewportMock.phone = true;
    renderShellWithEditor(makeExpansion(false), FITTING_EDITOR);

    const notCancelled = fireEvent.pointerDown(grabberOrThrow(), {
      clientY: 100,
      pointerId: 1,
    });

    expect(notCancelled).toBe(false);
  });

  it("puts the shell into its sheet state when expanded on phone", () => {
    viewportMock.phone = true;
    renderComposerShell(
      "images",
      <div data-testid="composer-utility">Drafts</div>,
      null,
      makeExpansion(true),
    );

    const editor = screen.getByTestId("composer-editor");
    const shell = editor.closest("[data-composer-shell]");
    const utility = screen.getByTestId("composer-utility");
    const overlay = utility.closest("[data-composer-utility-overlay]");
    const editorFrame = editor.closest("[data-composer-editor-frame]");

    expect(shell?.hasAttribute("data-composer-expanded")).toBe(true);
    // Not `fixed`: iOS draws no caret in a fixed sheet inside a chat tile.
    expect(shell?.className).not.toContain("fixed");
    expect(classTokens(overlay)).toContain("hidden");
    expect(editorFrame?.className).toContain("overflow-y-auto");
    // The dim is a sibling painted before the sheet, not part of it.
    const backdrop = shell?.previousElementSibling;
    expect(backdrop?.hasAttribute("data-composer-sheet-backdrop")).toBe(true);
    expect(backdrop?.className).toContain("fixed");
    expect(
      backdrop?.querySelector("[data-composer-sheet-slot]"),
    ).not.toBeNull();
  });

  it("keeps the shell in flow, collapsed, when not expanded on phone", () => {
    viewportMock.phone = true;
    renderComposerShell(
      "images",
      <div data-testid="composer-utility">Drafts</div>,
      null,
      makeExpansion(false),
    );

    const editor = screen.getByTestId("composer-editor");
    const shell = editor.closest("[data-composer-shell]");
    const utility = screen.getByTestId("composer-utility");
    const overlay = utility.closest("[data-composer-utility-overlay]");
    const editorFrame = editor.closest("[data-composer-editor-frame]");

    expect(shell?.hasAttribute("data-composer-expanded")).toBe(false);
    expect(shell?.className).not.toContain("fixed");
    // The overlay always carries `empty:hidden`; only a bare `hidden` token
    // (added when expanded) should be absent here.
    expect(classTokens(overlay)).not.toContain("hidden");
    expect(editorFrame?.className).not.toContain("overflow-y-auto");
  });
});

describe("ComposerShell focus layout", () => {
  afterEach(() => {
    viewportMock.phone = false;
  });

  function ToolbarProbe(): ReactNode {
    return <output>{String(use(ComposerFocusLayoutContext))}</output>;
  }

  function renderUnder(focusLayout: boolean, expanded: boolean): void {
    render(
      <ComposerFocusLayoutContext value={focusLayout}>
        <ComposerShell
          pickerStore={createComposerPickerStore()}
          onDragOver={() => undefined}
          onDrop={() => undefined}
          onDragEnter={() => undefined}
          onDragLeave={() => undefined}
          dragOverlayVariant="images"
          utilityRail={null}
          attachmentsStrip={null}
          editor={<div data-testid="composer-editor" />}
          toolbar={<ToolbarProbe />}
          expansion={{ expanded, onExpandedChange: () => undefined }}
        />
      </ComposerFocusLayoutContext>,
    );
  }

  function shell(): HTMLElement {
    const element = document.querySelector<HTMLElement>(
      "[data-composer-shell]",
    );
    if (element === null) throw new Error("no shell");
    return element;
  }

  it("draws one row and hands its toolbar the layout when the composer holds the focus", () => {
    renderUnder(true, false);
    expect(shell().hasAttribute("data-composer-focus-row")).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("true");
  });

  it("draws the full composer and its toolbar the full layout when it does not", () => {
    renderUnder(false, false);
    expect(shell().hasAttribute("data-composer-focus-row")).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("false");
  });

  describe("the pull zone over the draft's side of the row", () => {
    beforeEach(() => {
      viewportMock.phone = true;
    });

    /** The row with its owner's state, so opening the sheet re-renders it. */
    function RowWithOwner(props: {
      readonly onExpandedChange: (expanded: boolean) => void;
    }): ReactNode {
      const [expanded, setExpanded] = useState(false);
      return (
        <ComposerFocusLayoutContext value>
          {shellWith(
            {
              expanded,
              onExpandedChange: (next) => {
                props.onExpandedChange(next);
                setExpanded(next);
              },
            },
            FITTING_EDITOR,
          )}
        </ComposerFocusLayoutContext>
      );
    }

    function draftZone(): Element | null {
      return document.querySelector("[data-composer-draft-grabber]");
    }

    it("is the edge's pull: hidden from assistive technology, and one pull opens the sheet once and ends on release", () => {
      const onExpandedChange = vi.fn();
      render(<RowWithOwner onExpandedChange={onExpandedChange} />);
      const zone = draftZone();
      if (zone === null) throw new Error("no draft zone");
      expect(zone.getAttribute("aria-hidden")).toBe("true");
      expect(zone.childElementCount).toBe(0);

      fireEvent.pointerDown(zone, { clientY: 100, pointerId: 1 });
      fireEvent.pointerMove(zone, { clientY: 40, pointerId: 1 });
      // What follows the finger is the card, as from the edge's zone.
      expect(shell().hasAttribute("data-composer-pulling")).toBe(true);
      // The sheet took the row, and the zone with it; the sheet holds the
      // pointer, so the release reaches it.
      expect(draftZone()).toBeNull();
      fireEvent.pointerUp(shell(), { clientY: 40, pointerId: 1 });

      expect(shell().hasAttribute("data-composer-pulling")).toBe(false);
      expect(shell().style.getPropertyValue("--composer-sheet-top")).toBe("");
      expect(onExpandedChange).toHaveBeenCalledTimes(1);
      expect(onExpandedChange).toHaveBeenCalledWith(true);
    });

    it("is not drawn off the row", () => {
      renderShellWithEditor(makeExpansion(false), FITTING_EDITOR);
      expect(grabber()).not.toBeNull();
      expect(draftZone()).toBeNull();
    });
  });

  it("keeps a sheet pulled open as the sheet, with the full toolbar", () => {
    // Only a phone draws the sheet.
    viewportMock.phone = true;
    renderUnder(true, true);
    expect(shell().hasAttribute("data-composer-expanded")).toBe(true);
    expect(shell().hasAttribute("data-composer-focus-row")).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("false");
  });
});

describe("ComposerShell browser keyboard", () => {
  class FakeVisualViewport extends EventTarget {
    height = 500;
    offsetTop = 0;
    scale = 1;
  }

  function installKeyboardOverBrowser(): {
    readonly clientHeightReads: Mock<() => number>;
    readonly viewport: FakeVisualViewport;
  } {
    const clientHeightReads = vi.fn(() => 800);
    Object.defineProperty(document.documentElement, "clientHeight", {
      get: clientHeightReads,
      configurable: true,
    });
    const viewport = new FakeVisualViewport();
    Object.defineProperty(window, "visualViewport", {
      value: viewport,
      configurable: true,
    });
    return { clientHeightReads, viewport };
  }

  function slotOf(): HTMLElement | null {
    return document.querySelector("[data-composer-sheet-slot]");
  }

  afterEach(() => {
    viewportMock.phone = false;
    Reflect.deleteProperty(document.documentElement, "clientHeight");
    Reflect.deleteProperty(window, "visualViewport");
  });

  it("measures no cover and listens to no visual viewport while the sheet is closed", () => {
    viewportMock.phone = true;
    const { clientHeightReads, viewport } = installKeyboardOverBrowser();
    const listen = vi.spyOn(viewport, "addEventListener");
    renderShellWithEditor(makeExpansion(false), FITTING_EDITOR);
    expect(slotOf()).toBeNull();
    expect(clientHeightReads).not.toHaveBeenCalled();
    expect(listen).not.toHaveBeenCalled();
  });

  it("leaves the slot to the shell on the website, which already subtracts the keyboard", () => {
    viewportMock.phone = true;
    installKeyboardOverBrowser();
    setWebApp(true);
    try {
      renderShellWithEditor(makeExpansion(true), FITTING_EDITOR);
      expect(slotOf()?.style.bottom).toBe("");
    } finally {
      setWebApp(false);
    }
  });

  it("lifts the open sheet's slot by the cover a browser keyboard measures", () => {
    viewportMock.phone = true;
    installKeyboardOverBrowser();
    renderShellWithEditor(makeExpansion(true), FITTING_EDITOR);
    expect(slotOf()?.style.bottom).toBe("calc(300px + 1rem)");
  });
});

describe("ComposerShell top join", () => {
  afterEach(() => {
    viewportMock.phone = false;
  });

  function renderWithTopJoin(
    topJoin: ComposerTopJoin,
    expansion: ComposerExpansion | null,
  ): HTMLElement {
    render(
      <ComposerTopJoinContext value={topJoin}>
        <ComposerShell
          pickerStore={createComposerPickerStore()}
          onDragOver={() => undefined}
          onDrop={() => undefined}
          onDragEnter={() => undefined}
          onDragLeave={() => undefined}
          dragOverlayVariant={null}
          utilityRail={null}
          attachmentsStrip={null}
          editor={<div data-testid="composer-editor" />}
          toolbar={<div />}
          expansion={expansion}
        />
      </ComposerTopJoinContext>,
    );
    const el = document.querySelector("[data-composer-shell]");
    if (!(el instanceof HTMLElement)) {
      throw new Error("expected [data-composer-shell]");
    }
    return el;
  }

  it("squares the top corners when joined to the dock frame", () => {
    const el = renderWithTopJoin("frame", null);
    expect(classTokens(el)).toContain("rounded-t-none");
  });

  it("keeps rounded top corners when top join is null", () => {
    const el = renderWithTopJoin(null, null);
    expect(classTokens(el)).not.toContain("rounded-t-none");
  });

  it("squares only the top-right corner when joined as a tab", () => {
    const el = renderWithTopJoin("tab", null);
    expect(classTokens(el)).toContain("rounded-se-none");
    expect(classTokens(el)).not.toContain("rounded-t-none");
  });

  it("keeps rounded top corners when joined to the dock frame while the phone sheet is expanded", () => {
    viewportMock.phone = true;
    const el = renderWithTopJoin("frame", makeExpansion(true));
    expect(el.hasAttribute("data-composer-expanded")).toBe(true);
    expect(classTokens(el)).not.toContain("rounded-t-none");
  });
});

function ScrollableEditor(props: {
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly initialScrollTop: number;
}): ReactNode {
  const { scrollHeight, clientHeight, initialScrollTop } = props;
  const ref = useCallback(
    (element: HTMLTextAreaElement | null) => {
      if (element === null) return;
      Object.defineProperty(element, "scrollHeight", {
        value: scrollHeight,
        configurable: true,
      });
      Object.defineProperty(element, "clientHeight", {
        value: clientHeight,
        configurable: true,
      });
      element.scrollTop = initialScrollTop;
    },
    [scrollHeight, clientHeight, initialScrollTop],
  );
  return (
    <textarea
      ref={ref}
      aria-label="Message"
      data-testid="composer-editor"
      data-composer-editor=""
    />
  );
}

describe("ComposerShell desktop expansion and scroll fades", () => {
  beforeEach(() => {
    viewportMock.phone = false;
  });

  it("shows no expand chrome or scroll fade while a desktop draft fits", () => {
    renderShellWithEditor(makeExpansion(false), FITTING_EDITOR);

    expect(grabber()).toBeNull();
    expect(screen.queryByRole("button", { name: /composer/i })).toBeNull();
    const frame = screen
      .getByTestId("composer-editor")
      .closest("[data-composer-editor-frame]");
    expect(frame?.hasAttribute("data-scroll-fade")).toBe(false);
    expect(classTokens(frame)).not.toContain("pr-10");
  });

  it("reveals the desktop expand button on overflow, preserves focus on press, and updates scroll fades on scroll", () => {
    const expansion = makeExpansion(false);
    renderShellWithEditor(
      expansion,
      <ScrollableEditor
        scrollHeight={300}
        clientHeight={120}
        initialScrollTop={0}
      />,
    );

    const editor = screen.getByTestId("composer-editor");
    const frame = editor.closest("[data-composer-editor-frame]");
    const button = screen.getByRole("button", { name: "Expand composer" });

    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(classTokens(frame)).toContain("pr-10");
    expect(frame?.getAttribute("data-scroll-fade")).toBe("bottom");

    editor.scrollTop = 60;
    fireEvent.scroll(editor);
    expect(frame?.getAttribute("data-scroll-fade")).toBe("both");

    editor.scrollTop = 180;
    fireEvent.scroll(editor);
    expect(frame?.getAttribute("data-scroll-fade")).toBe("top");

    const notCancelled = fireEvent.mouseDown(button);
    expect(notCancelled).toBe(false);
    fireEvent.click(button);
    expect(expansion.onExpandedChange).toHaveBeenCalledWith(true);
  });

  it("toggles desktop expansion via Mod+Shift+E only when focus is inside an overflowing or expanded shell", async () => {
    const fittingExpansion = makeExpansion(false);
    const view = render(shellWith(fittingExpansion, FITTING_EDITOR));
    const fittingEditor = screen.getByTestId("composer-editor");
    fittingEditor.setAttribute("tabindex", "0");
    fittingEditor.focus();

    const mod = isMac();
    fireEvent.keyDown(window, {
      key: "e",
      code: "KeyE",
      metaKey: mod,
      ctrlKey: !mod,
      shiftKey: true,
    });
    expect(fittingExpansion.onExpandedChange).not.toHaveBeenCalled();

    const overflowExpansion = makeExpansion(false);
    view.rerender(
      shellWith(
        overflowExpansion,
        <ScrollableEditor
          scrollHeight={300}
          clientHeight={120}
          initialScrollTop={0}
        />,
      ),
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Expand composer" }),
      ).not.toBeNull();
    });
    const overflowingEditor = screen.getByTestId("composer-editor");
    overflowingEditor.focus();

    // Matches the physical KeyE position even when the active layout emits a
    // non-Latin character.
    fireEvent.keyDown(window, {
      key: "у",
      code: "KeyE",
      metaKey: mod,
      ctrlKey: !mod,
      shiftKey: true,
    });
    expect(overflowExpansion.onExpandedChange).toHaveBeenCalledTimes(1);
    expect(overflowExpansion.onExpandedChange).toHaveBeenCalledWith(true);
  });

  it("renders the desktop sheet header, drops scroll fades, and collapses via header button, backdrop press, or Escape", () => {
    const expansion = makeExpansion(true);
    renderShellWithEditor(
      expansion,
      <ScrollableEditor
        scrollHeight={300}
        clientHeight={120}
        initialScrollTop={60}
      />,
    );

    const editor = screen.getByTestId("composer-editor");
    const shell = editor.closest("[data-composer-shell]");
    const frame = editor.closest("[data-composer-editor-frame]");
    const backdrop = document.querySelector("[data-composer-sheet-backdrop]");
    const slot = document.querySelector("[data-composer-sheet-slot]");
    const collapseButton = screen.getByRole("button", {
      name: "Collapse composer",
    });

    expect(shell?.hasAttribute("data-composer-expanded")).toBe(true);
    expect(
      document.querySelector("[data-composer-sheet-header]"),
    ).not.toBeNull();
    expect(frame?.hasAttribute("data-scroll-fade")).toBe(false);
    expect(classTokens(slot)).toContain("max-w-4xl");
    expect(collapseButton.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(collapseButton);
    expect(expansion.onExpandedChange).toHaveBeenNthCalledWith(1, false);

    if (backdrop === null) throw new Error("backdrop missing");
    fireEvent.pointerDown(backdrop);
    expect(expansion.onExpandedChange).toHaveBeenNthCalledWith(2, false);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(expansion.onExpandedChange).toHaveBeenNthCalledWith(3, false);
  });

  it("defers Escape to an open composer picker or floating popover before collapsing the desktop sheet", () => {
    const pickerStore = createComposerPickerStore();
    pickerStore.setState({ open: true });
    const expansion = makeExpansion(true);
    render(
      <ComposerShell
        pickerStore={pickerStore}
        onDragOver={() => undefined}
        onDrop={() => undefined}
        onDragEnter={() => undefined}
        onDragLeave={() => undefined}
        dragOverlayVariant={null}
        utilityRail={null}
        attachmentsStrip={null}
        editor={FITTING_EDITOR}
        toolbar={<div />}
        expansion={expansion}
      />,
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(expansion.onExpandedChange).not.toHaveBeenCalled();

    pickerStore.setState({ open: false });
    const popper = document.createElement("div");
    popper.setAttribute("data-radix-popper-content-wrapper", "");
    const content = document.createElement("div");
    content.setAttribute("data-state", "open");
    popper.append(content);
    document.body.append(popper);
    try {
      fireEvent.keyDown(window, { key: "Escape" });
      expect(expansion.onExpandedChange).not.toHaveBeenCalled();
    } finally {
      popper.remove();
    }

    fireEvent.keyDown(window, { key: "Escape" });
    expect(expansion.onExpandedChange).toHaveBeenCalledWith(false);
  });

  it("collapses only the focused expanded desktop composer when two are open", () => {
    const first = makeExpansion(true);
    const second = makeExpansion(true);
    render(
      <>
        {shellWith(
          first,
          <textarea
            aria-label="First draft"
            data-testid="first-editor"
            data-composer-editor=""
          />,
        )}
        {shellWith(
          second,
          <textarea
            aria-label="Second draft"
            data-testid="second-editor"
            data-composer-editor=""
          />,
        )}
      </>,
    );

    screen.getByTestId("second-editor").focus();
    fireEvent.keyDown(window, { key: "Escape" });

    expect(first.onExpandedChange).not.toHaveBeenCalled();
    expect(second.onExpandedChange).toHaveBeenCalledTimes(1);
    expect(second.onExpandedChange).toHaveBeenCalledWith(false);
  });

  it("skips a hidden tab's expanded composer on Escape and collapses the visible one", () => {
    const hiddenExpansion = makeExpansion(true);
    const visibleExpansion = makeExpansion(true);
    render(
      <>
        <div aria-hidden="true" data-visible="false">
          {shellWith(hiddenExpansion, FITTING_EDITOR)}
        </div>
        <div data-visible="true">
          {shellWith(visibleExpansion, FITTING_EDITOR)}
        </div>
      </>,
    );

    fireEvent.keyDown(window, { key: "Escape" });

    expect(hiddenExpansion.onExpandedChange).not.toHaveBeenCalled();
    expect(visibleExpansion.onExpandedChange).toHaveBeenCalledTimes(1);
    expect(visibleExpansion.onExpandedChange).toHaveBeenCalledWith(false);
  });

  it("collapses on Escape from an editor inside the sheet that calls preventDefault, while ignoring composing events and outside preventDefault", () => {
    const expansion = makeExpansion(true);
    const outsidePrevent = vi.fn((event: KeyboardEvent) => {
      event.preventDefault();
    });
    render(
      <div>
        <button
          type="button"
          data-testid="outside-control"
          onKeyDown={outsidePrevent}
        >
          Outside
        </button>
        {shellWith(
          expansion,
          <div
            data-testid="prosemirror-like-editor"
            data-composer-editor=""
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-label="Message"
            tabIndex={0}
            onKeyDown={(event) => {
              if (event.key === "Escape") event.preventDefault();
            }}
          />,
        )}
      </div>,
    );

    const outside = screen.getByTestId("outside-control");
    outside.focus();
    fireEvent.keyDown(outside, { key: "Escape" });
    expect(outsidePrevent).toHaveBeenCalledTimes(1);
    expect(expansion.onExpandedChange).not.toHaveBeenCalled();

    const editor = screen.getByTestId("prosemirror-like-editor");
    editor.focus();
    fireEvent.keyDown(editor, { key: "Escape", isComposing: true });
    expect(expansion.onExpandedChange).not.toHaveBeenCalled();

    fireEvent.keyDown(editor, { key: "Escape" });
    expect(expansion.onExpandedChange).toHaveBeenCalledTimes(1);
    expect(expansion.onExpandedChange).toHaveBeenCalledWith(false);
  });
});
