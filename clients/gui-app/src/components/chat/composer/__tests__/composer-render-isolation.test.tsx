import {
  Profiler,
  useLayoutEffect,
  useRef,
  useState,
  type ProfilerOnRenderCallback,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { EditorView } from "@tiptap/pm/view";

import type { ImageAttachmentAttrs } from "@/components/chat/composer/editor/extensions/image-attachment-extension";
import { composerInlineChipClassNames } from "@/components/chat/composer/nodes/composer-inline-chip-classnames";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ComposerPromptEditor } from "../composer-prompt-editor";
import type { ComposerPromptEditorHandle } from "../composer-prompt-editor";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "../picker/composer-picker-store";
import {
  PaneActivationFocusIntentContext,
  type PaneActivationFocusIntent,
} from "@/components/epic-canvas/pane-activation";
import { PaneFocusProbeContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  focusTerminalInstance,
  registerTerminalFocus,
  resetTerminalFocusRegistryForTests,
} from "@/lib/terminals/terminal-focus-registry";
import {
  focusActiveComposer,
  focusRegisteredActiveComposer,
  registerComposerFocus,
} from "@/lib/composer/composer-focus-registry";
import { PrimaryFocusCoordinatorProvider } from "@/lib/focus/primary-focus-coordinator-provider";
import {
  handlePrimaryFocus,
  hasPrimaryFocusIntent,
  reconcilePrimaryFocus,
  resetPrimaryFocusCoordinatorForTests,
} from "@/lib/focus/primary-focus-coordinator";

afterEach(() => {
  cleanup();
  resetTerminalFocusRegistryForTests();
  resetPrimaryFocusCoordinatorForTests();
  vi.restoreAllMocks();
});

function MaximizedTerminalFocusProbe() {
  const terminalRef = useRef<HTMLButtonElement | null>(null);
  const pickerStore = useState<ComposerPickerStore>(() =>
    createComposerPickerStore(),
  )[0];
  useLayoutEffect(() => {
    const terminal = terminalRef.current;
    if (terminal === null) return;
    const unregister = registerTerminalFocus(
      "delayed-composer-terminal",
      () => terminal.focus(),
      (activeElement) => activeElement === terminal,
      () => terminal.isConnected,
    );
    focusTerminalInstance("delayed-composer-terminal");
    return unregister;
  }, []);
  return (
    <div data-primary-focus-scope="true">
      <button ref={terminalRef} type="button" aria-label="Terminal input" />
      <ComposerPromptEditor
        ref={null}
        initialContent={emptyContent()}
        initialSelection={null}
        pickerStore={pickerStore}
        placeholder="test"
        editorClassName={undefined}
        isActive
        disabled={false}
        slashProviderId="claude"
        hasPastedImageBytes={null}
        ingestPastedComposerImages={null}
        stabilizeImageAttachmentCaret={false}
        onDocumentChange={() => undefined}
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
    </div>
  );
}

interface HarnessProps {
  readonly profileRender: ProfilerOnRenderCallback;
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly initialContent: JsonContent;
  readonly initialSelection: {
    readonly from: number;
    readonly to: number;
  } | null;
  readonly stabilizeImageAttachmentCaret: boolean;
}

function Harness({
  profileRender,
  handleRef,
  initialContent,
  initialSelection,
  stabilizeImageAttachmentCaret,
}: HarnessProps) {
  const [pickerStore] = useState<ComposerPickerStore>(() =>
    createComposerPickerStore(),
  );
  const setHandle = (instance: ComposerPromptEditorHandle | null): void => {
    handleRef.current = instance;
  };
  return (
    <Profiler id="composer-editor" onRender={profileRender}>
      <ComposerPromptEditor
        ref={setHandle}
        initialContent={initialContent}
        initialSelection={initialSelection}
        pickerStore={pickerStore}
        placeholder="test"
        editorClassName={undefined}
        isActive={false}
        disabled={false}
        slashProviderId="claude"
        hasPastedImageBytes={null}
        ingestPastedComposerImages={null}
        stabilizeImageAttachmentCaret={stabilizeImageAttachmentCaret}
        onDocumentChange={() => undefined}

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
    </Profiler>
  );
}

function PaneProbedEditor({
  isPaneFocused,
  handleRef,
  disabled,
}: {
  readonly isPaneFocused: () => boolean;
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly disabled: boolean;
}) {
  const [pickerStore] = useState<ComposerPickerStore>(() =>
    createComposerPickerStore(),
  );
  const setHandle = (instance: ComposerPromptEditorHandle | null): void => {
    handleRef.current = instance;
  };
  return (
    <PaneFocusProbeContext.Provider value={isPaneFocused}>
      <ComposerPromptEditor
        ref={setHandle}
        initialContent={emptyContent()}
        initialSelection={null}
        pickerStore={pickerStore}
        placeholder="test"
        editorClassName={undefined}
        isActive
        disabled={disabled}
        slashProviderId="claude"
        hasPastedImageBytes={null}
        ingestPastedComposerImages={null}
        stabilizeImageAttachmentCaret={false}
        onDocumentChange={() => undefined}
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
    </PaneFocusProbeContext.Provider>
  );
}

describe("ComposerPromptEditor render isolation", () => {
  it("does not pull focus back in its frame after another surface takes ownership", async () => {
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const view = render(
      <Harness
        profileRender={() => undefined}
        handleRef={handleRef}
        initialContent={emptyContent()}
        initialSelection={null}
        stabilizeImageAttachmentCaret={false}
      />,
    );
    await waitFor(() => expect(handleRef.current?.isReady()).toBe(true));
    const competingSurface = document.createElement("button");
    view.container.append(competingSurface);
    competingSurface.focus();
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const viewFocus = vi.spyOn(EditorView.prototype, "focus");

    // The editor takes focus in the task that asks for it; only the frame
    // that places the caret is deferred.
    expect(focusActiveComposer()).toBe(true);
    expect(viewFocus).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(1);
    competingSurface.focus();
    handlePrimaryFocus(document.createElement("webview"));
    act(() => {
      frames[0]?.(0);
    });

    expect(document.activeElement).toBe(competingSurface);
    expect(viewFocus).toHaveBeenCalledTimes(1);

    // A new request focuses at once again, which fulfils its intent before
    // the frame; the frame only places the caret.
    expect(focusActiveComposer()).toBe(true);
    expect(hasPrimaryFocusIntent((target) => target.kind === "composer")).toBe(
      false,
    );
    expect(frames).toHaveLength(2);
    act(() => {
      frames[1]?.(0);
    });
    expect(viewFocus).toHaveBeenCalledTimes(2);
  });

  it("reveals the caret on the next frame after synchronous Safari focus retires the composer intent, unless focus moves away", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
    );
    const dispatchSpy = vi.spyOn(EditorView.prototype, "dispatch");
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const view = render(
      <Harness
        profileRender={() => undefined}
        handleRef={handleRef}
        initialContent={emptyContent()}
        initialSelection={null}
        stabilizeImageAttachmentCaret={false}
      />,
    );
    await waitFor(() => expect(handleRef.current?.isReady()).toBe(true));
    const editorDom = view.container.querySelector<HTMLElement>(
      "[data-composer-editor]",
    );
    expect(editorDom).not.toBeNull();
    if (editorDom === null) throw new Error("editor element missing");

    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const viewFocus = vi.spyOn(EditorView.prototype, "focus");
    dispatchSpy.mockClear();
    const scrollTransactionCount = (): number =>
      dispatchSpy.mock.calls.filter(([tr]) => tr.scrolledIntoView).length;

    expect(focusActiveComposer()).toBe(true);
    expect(document.activeElement).toBe(editorDom);
    expect(hasPrimaryFocusIntent((target) => target.kind === "composer")).toBe(
      false,
    );
    expect(frames).toHaveLength(1);

    act(() => {
      frames[0]?.(0);
    });
    expect(viewFocus).toHaveBeenCalledTimes(1);
    expect(scrollTransactionCount()).toBe(1);

    editorDom.blur();
    const competingSurface = document.createElement("button");
    view.container.append(competingSurface);
    expect(focusActiveComposer()).toBe(true);
    expect(document.activeElement).toBe(editorDom);
    expect(frames).toHaveLength(2);

    competingSurface.focus();
    act(() => {
      frames[1]?.(0);
    });
    expect(document.activeElement).toBe(competingSurface);
    expect(viewFocus).toHaveBeenCalledTimes(1);
    expect(scrollTransactionCount()).toBe(1);
  });

  it("does not steal focus into an inactive split partner when mounted with isActive in an unfocused pane", () => {
    vi.useFakeTimers();
    const externalControl = document.createElement("button");
    const partner = document.createElement("textarea");
    document.body.append(externalControl, partner);
    externalControl.focus();
    const partnerFocus = vi.fn();
    const unregisterPartner = registerComposerFocus(
      "inactive-split-partner",
      {
        focus: (isCurrent) => {
          partnerFocus();
          if (isCurrent()) partner.focus();
        },
        containsActiveElement: (activeElement) => activeElement === partner,
        isEligible: () => partner.isConnected,
      },
      false,
      () => true,
    );
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const pickerStore = createComposerPickerStore();

    try {
      render(
        <PaneFocusProbeContext.Provider value={() => false}>
          <ComposerPromptEditor
            ref={(instance) => {
              handleRef.current = instance;
            }}
            initialContent={emptyContent()}
            initialSelection={null}
            pickerStore={pickerStore}
            placeholder="test"
            editorClassName={undefined}
            isActive
            disabled={false}
            slashProviderId="claude"
            hasPastedImageBytes={null}
            ingestPastedComposerImages={null}
            stabilizeImageAttachmentCaret={false}
            onDocumentChange={() => undefined}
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
        </PaneFocusProbeContext.Provider>,
      );
      act(() => {
        vi.advanceTimersByTime(100);
      });

      expect(handleRef.current?.isReady()).toBe(true);
      expect(partnerFocus).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(externalControl);
    } finally {
      unregisterPartner();
      externalControl.remove();
      partner.remove();
      vi.useRealTimers();
    }
  });

  it("treats disabled editors and unfocused panes as ineligible and cancels pending focus when disabled", async () => {
    let paneFocused = true;
    const probe = (): boolean => paneFocused;
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const renderEditor = (disabled: boolean) => (
      <PaneProbedEditor
        isPaneFocused={probe}
        handleRef={handleRef}
        disabled={disabled}
      />
    );

    const view = render(renderEditor(true));
    await waitFor(() => expect(handleRef.current?.isReady()).toBe(true));

    expect(hasPrimaryFocusIntent((target) => target.kind === "composer")).toBe(
      false,
    );
    expect(focusRegisteredActiveComposer()).toBe(false);
    expect(focusActiveComposer()).toBe(false);
    expect(hasPrimaryFocusIntent((target) => target.kind === "composer")).toBe(
      false,
    );

    view.rerender(renderEditor(false));
    const competingSurface = document.createElement("button");
    view.container.append(competingSurface);
    competingSurface.focus();

    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    // The editor cannot take focus yet, so its synchronous attempt does not
    // land and the intent parks for the frame.
    const viewFocus = vi
      .spyOn(EditorView.prototype, "focus")
      .mockImplementation(() => undefined);

    expect(focusRegisteredActiveComposer()).toBe(true);
    expect(viewFocus).toHaveBeenCalledTimes(1);
    expect(hasPrimaryFocusIntent((target) => target.kind === "composer")).toBe(
      true,
    );
    expect(frames).toHaveLength(1);

    // Losing pane focus while an intent is parked makes the endpoint ineligible
    // on direct reconcile and skips its queued focus frame.
    paneFocused = false;
    expect(reconcilePrimaryFocus()).toBe(false);
    act(() => {
      frames[0]?.(0);
    });
    expect(viewFocus).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(competingSurface);

    // Disabling the editor cancels any still-parked intent instead of leaving
    // it attached to the coordinator.
    paneFocused = true;
    view.rerender(renderEditor(true));
    expect(hasPrimaryFocusIntent((target) => target.kind === "composer")).toBe(
      false,
    );
    expect(reconcilePrimaryFocus()).toBe(false);
    expect(viewFocus).toHaveBeenCalledTimes(1);
  });

  it("scrolls and refocuses nothing in the caret frame once the pane loses focus or the editor is disabled", async () => {
    const dispatchSpy = vi.spyOn(EditorView.prototype, "dispatch");
    let paneFocused = true;
    const probe = (): boolean => paneFocused;
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const renderEditor = (disabled: boolean) => (
      <PaneProbedEditor
        isPaneFocused={probe}
        handleRef={handleRef}
        disabled={disabled}
      />
    );
    const view = render(renderEditor(false));
    await waitFor(() => expect(handleRef.current?.isReady()).toBe(true));
    const editorDom = view.container.querySelector<HTMLElement>(
      "[data-composer-editor]",
    );
    expect(editorDom).not.toBeNull();
    const competingSurface = document.createElement("button");
    view.container.append(competingSurface);
    competingSurface.focus();

    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const viewFocus = vi.spyOn(EditorView.prototype, "focus");
    dispatchSpy.mockClear();
    const scrollTransactionCount = (): number =>
      dispatchSpy.mock.calls.filter(([tr]) => tr.scrolledIntoView).length;

    expect(focusRegisteredActiveComposer()).toBe(true);
    expect(document.activeElement).toBe(editorDom);
    expect(hasPrimaryFocusIntent((target) => target.kind === "composer")).toBe(
      false,
    );
    expect(frames).toHaveLength(1);

    paneFocused = false;
    act(() => {
      frames[0]?.(0);
    });
    expect(scrollTransactionCount()).toBe(0);
    expect(viewFocus).toHaveBeenCalledTimes(1);

    paneFocused = true;
    competingSurface.focus();
    expect(focusRegisteredActiveComposer()).toBe(true);
    expect(document.activeElement).toBe(editorDom);
    expect(hasPrimaryFocusIntent((target) => target.kind === "composer")).toBe(
      false,
    );
    expect(frames).toHaveLength(2);

    view.rerender(renderEditor(true));
    act(() => {
      frames[1]?.(0);
    });
    expect(scrollTransactionCount()).toBe(0);
    expect(viewFocus).toHaveBeenCalledTimes(2);
  });

  it("does not overwrite restored terminal focus after its delayed editor mount", async () => {
    const view = render(
      <PrimaryFocusCoordinatorProvider>
        <MaximizedTerminalFocusProbe />
      </PrimaryFocusCoordinatorProvider>,
    );
    const terminal = view.getByRole("button", { name: "Terminal input" });
    expect(document.activeElement).toBe(terminal);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => {
      expect(
        view.container.querySelector("[data-composer-editor]"),
      ).not.toBeNull();
    });
    expect(document.activeElement).toBe(terminal);
  });

  it("does not steal focus from the control that activated its pane", async () => {
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    const pickerStore = createComposerPickerStore();
    let yieldCheckCount = 0;
    let shouldYield = true;
    const focusIntent: PaneActivationFocusIntent = {
      mark: () => undefined,
      shouldYieldAutoFocus: () => {
        yieldCheckCount += 1;
        return shouldYield;
      },
    };
    const initialContent = emptyContent();
    const renderEditor = (isActive: boolean) => (
      <PaneActivationFocusIntentContext.Provider value={focusIntent}>
        <ComposerPromptEditor
          ref={(instance) => {
            handleRef.current = instance;
          }}
          initialContent={initialContent}
          initialSelection={null}
          pickerStore={pickerStore}
          placeholder="test"
          editorClassName={undefined}
          isActive={isActive}
          disabled={false}
          slashProviderId="claude"
          hasPastedImageBytes={null}
          ingestPastedComposerImages={null}
          stabilizeImageAttachmentCaret={false}
          onDocumentChange={() => undefined}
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
      </PaneActivationFocusIntentContext.Provider>
    );
    const view = render(renderEditor(false));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(handleRef.current?.isReady()).toBe(true);

    const control = document.createElement("button");
    view.container.append(control);
    control.focus();
    view.rerender(renderEditor(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(yieldCheckCount).toBe(1);
    expect(document.activeElement).toBe(control);

    // Nested route synchronization can briefly reapply the previous pane and
    // then this pane again. The same activation intent must cover both active
    // edges instead of being consumed by the first one.
    view.rerender(renderEditor(false));
    view.rerender(renderEditor(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(yieldCheckCount).toBe(2);
    expect(document.activeElement).toBe(control);

    // Once the bounded activation intent expires, a landing-surface focus
    // restoration may already have put the keyboard back in its terminal or
    // another remembered control before this passive composer effect runs.
    // The composer must not overwrite focus that is already inside its own
    // primary-focus scope.
    shouldYield = false;
    view.container.dataset.primaryFocusScope = "true";
    view.rerender(renderEditor(false));
    control.focus();
    view.rerender(renderEditor(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(yieldCheckCount).toBe(3);
    expect(document.activeElement).toBe(control);
  });

  it("does not re-render the editor wrapper on focus / typing", async () => {
    const phases: string[] = [];
    const profileRender: ProfilerOnRenderCallback = (_id, phase) => {
      phases.push(phase);
    };
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    render(
      <Harness
        profileRender={profileRender}
        handleRef={handleRef}
        initialContent={emptyContent()}
        initialSelection={null}
        stabilizeImageAttachmentCaret={false}
      />,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const updatesAfterMount = phases.filter((p) => p === "update").length;

    const handle = handleRef.current;
    expect(handle).not.toBeNull();
    if (handle === null) throw new Error("editor handle missing");
    act(() => {
      handle.focus();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const finalUpdates = phases.filter((p) => p === "update").length;
    expect(finalUpdates - updatesAfterMount).toBeLessThanOrEqual(1);
  });

  it("maps a legacy attachmentGroup selection before applying it", async () => {
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    render(
      <Harness
        profileRender={NOOP_PROFILE}
        handleRef={handleRef}
        initialContent={legacyImageContent("abcdef")}
        initialSelection={{ from: 7, to: 7 }}
        stabilizeImageAttachmentCaret={false}
      />,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const handle = handleRef.current;
    expect(handle).not.toBeNull();
    if (handle === null) throw new Error("editor handle missing");
    act(() => {
      handle.insertImageAttachments([imageAttrs("img-new")], "caret");
    });

    expect(inlineSequence(handle.getJSON())).toEqual([
      "image:img-legacy",
      "text:abc",
      "image:img-new",
      "text:def",
    ]);
  });

  it("renders inserted images as visible inline atom chips", async () => {
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    render(
      <Harness
        profileRender={NOOP_PROFILE}
        handleRef={handleRef}
        initialContent={emptyContent()}
        initialSelection={null}
        stabilizeImageAttachmentCaret={false}
      />,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const handle = handleRef.current;
    expect(handle).not.toBeNull();
    if (handle === null) throw new Error("editor handle missing");
    act(() => {
      handle.insertImageAttachments([imageAttrs("img-1")], "caret");
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const chip = document.querySelector<HTMLElement>(
      "[data-composer-image-atom]",
    );
    expect(chip).not.toBeNull();
    if (chip === null) throw new Error("expected image atom chip");
    expect(chip.textContent).toContain("Image#1");
    expect(chip.getAttribute("aria-label")).toBe("Attached Image#1: img-1.png");
    expect(chip.getAttribute("style") ?? "").not.toContain(
      "visibility: hidden",
    );
  });

  it("stabilizes a terminal image atom with real inline text content when requested", async () => {
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    render(
      <Harness
        profileRender={NOOP_PROFILE}
        handleRef={handleRef}
        initialContent={emptyContent()}
        initialSelection={null}
        stabilizeImageAttachmentCaret
      />,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const handle = handleRef.current;
    expect(handle).not.toBeNull();
    if (handle === null) throw new Error("editor handle missing");
    act(() => {
      handle.insertImageAttachments([imageAttrs("img-1")], "caret");
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(document.querySelector("br.ProseMirror-trailingBreak")).toBeNull();
    expect(inlineSequence(handle.getJSON())).toEqual(["image:img-1", "text: "]);
  });

  it("renumbers visible image atom chips from document order", async () => {
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    render(
      <Harness
        profileRender={NOOP_PROFILE}
        handleRef={handleRef}
        initialContent={duplicateImageContent()}
        initialSelection={null}
        stabilizeImageAttachmentCaret={false}
      />,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(
      Array.from(
        document.querySelectorAll<HTMLElement>("[data-composer-image-atom]"),
      ).map((chip) => chip.textContent),
    ).toEqual(["Image#1", "Image#2"]);
  });

  it("updates existing image atom labels when a new image is inserted before them", async () => {
    const handleRef: { current: ComposerPromptEditorHandle | null } = {
      current: null,
    };
    render(
      <Harness
        profileRender={NOOP_PROFILE}
        handleRef={handleRef}
        initialContent={singleImageContent()}
        initialSelection={{ from: 1, to: 1 }}
        stabilizeImageAttachmentCaret={false}
      />,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(imageChipLabels()).toEqual(["Image#1"]);
    const handle = handleRef.current;
    expect(handle).not.toBeNull();
    if (handle === null) throw new Error("editor handle missing");
    act(() => {
      handle.insertImageAttachments([imageAttrs("img-new")], "caret");
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(imageChipLabels()).toEqual(["Image#1", "Image#2"]);
    expect(imageChipIds()).toEqual(["img-new", "img-old"]);
  });

  it("uses shared sizing classes for slash, image, and mention chips", async () => {
    render(
      <TooltipProvider delayDuration={0}>
        <Harness
          profileRender={NOOP_PROFILE}
          handleRef={{ current: null }}
          initialContent={mixedChipContent()}
          initialSelection={null}
          stabilizeImageAttachmentCaret={false}
        />
      </TooltipProvider>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const chips = Array.from(
      document.querySelectorAll<HTMLElement>("[data-composer-chip]"),
    );
    const chipsByKind = new Map(
      chips.map((chip) => [chip.dataset.composerChip, chip]),
    );
    expect(Array.from(chipsByKind.keys()).sort()).toEqual([
      "image-attachment",
      "mention",
      "slash-command",
    ]);

    const sharedClasses = composerInlineChipClassNames("regular")
      .root.split(" ")
      .filter((className) => !className.startsWith("text-"));
    for (const chip of chips) {
      expect(chip.className.split(" ")).toEqual(
        expect.arrayContaining(sharedClasses),
      );
    }
  });
});

const NOOP_PROFILE: ProfilerOnRenderCallback = () => undefined;

function emptyContent(): JsonContent {
  return { type: "doc", content: [{ type: "paragraph" }] };
}

function legacyImageContent(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "attachmentGroup",
        content: [imageNode("img-legacy")],
      },
      {
        type: "paragraph",
        content: [{ type: "text", text }],
      },
    ],
  };
}

function duplicateImageContent(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          imageNodeWithFileName("img-1", "image.png"),
          { type: "text", text: " and " },
          imageNodeWithFileName("img-2", "image.png"),
        ],
      },
    ],
  };
}

function singleImageContent(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [imageNodeWithFileName("img-old", "image.png")],
      },
    ],
  };
}

function mixedChipContent(): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "slashCommand", attrs: { commandName: "plan" } },
          { type: "text", text: " " },
          imageNode("img-1"),
          { type: "text", text: " " },
          {
            type: "mention",
            attrs: {
              contextType: "file",
              id: "src/sentry.ts",
              path: "src/sentry.ts",
              pathKind: "file",
              relPath: "src/sentry.ts",
              absolutePath: "/abs/src/sentry.ts",
              workspacePath: "/abs",
              label: "src/sentry.ts",
              description: "/abs/src/sentry.ts",
            },
          },
        ],
      },
    ],
  };
}

function imageNode(id: string): JsonContent {
  return imageNodeWithFileName(id, `${id}.png`);
}

function imageNodeWithFileName(id: string, fileName: string): JsonContent {
  return {
    type: "imageAttachment",
    attrs: {
      id,
      fileName,
      b64content: id,
      mimeType: "image/png",
      size: id.length,
    },
  };
}

function imageAttrs(id: string): ImageAttachmentAttrs {
  return {
    id,
    fileName: `${id}.png`,
    b64content: id,
    mimeType: "image/png",
    size: id.length,
    byHashEligible: true,
  };
}

function inlineSequence(content: JsonContent): string[] {
  const paragraph = content.content?.[0];
  return (paragraph?.content ?? []).flatMap((node) => {
    if (node.type === "imageAttachment") {
      const id = node.attrs?.id;
      return typeof id === "string" ? [`image:${id}`] : [];
    }
    if (node.type === "text") return [`text:${node.text ?? ""}`];
    return [];
  });
}

function imageChipLabels(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-composer-image-atom]"),
  ).map((chip) => chip.textContent);
}

function imageChipIds(): string[] {
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-composer-image-atom]"),
  ).flatMap((chip) => {
    const id = chip.dataset.composerImageId;
    return id === undefined ? [] : [id];
  });
}
