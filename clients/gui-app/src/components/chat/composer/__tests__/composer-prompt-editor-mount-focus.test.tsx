/**
 * A composer that mounts active inside a focused surface holds the caret once
 * the commit that mounts it has run its effects, and only it: the surface's
 * pane-focus probe has no ref until its own element attaches, so a focus
 * request that ran before then would not count the new composer as focused,
 * and the registry's inactive fallback would focus a visible partner and
 * re-activate that partner's surface. A composer that turns inactive does not
 * take focus back from the request it was focused for.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PaneActivationFocusIntentContext,
  usePaneActivationOwnership,
} from "@/components/epic-canvas/pane-activation";
import { SurfacePresentationBoundary } from "@/components/layout/surface-presentation-boundary";
import { resetPrimaryFocusCoordinatorForTests } from "@/lib/focus/primary-focus-coordinator";
import { focusActiveComposer } from "@/lib/composer/composer-focus-registry";
import { PrimaryFocusCoordinatorProvider } from "@/lib/focus/primary-focus-coordinator-provider";
import { ComposerPromptEditor } from "../composer-prompt-editor";
import { createComposerPickerStore } from "../picker/composer-picker-store";
import { editableIn, editorOf, typeInto } from "./composer-editor-dom-support";

afterEach(() => {
  cleanup();
  resetPrimaryFocusCoordinatorForTests();
});

function Surface(props: {
  readonly focused: boolean;
  readonly activate: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const paneActivation = usePaneActivationOwnership({
    active: props.focused,
    activate: props.activate,
  });
  return (
    <PaneActivationFocusIntentContext.Provider
      value={paneActivation.focusIntent}
    >
      <div onFocusCapture={paneActivation.onFocusCapture}>
        <SurfacePresentationBoundary visible focused={props.focused}>
          {props.children}
        </SurfacePresentationBoundary>
      </div>
    </PaneActivationFocusIntentContext.Provider>
  );
}

function ParentLayoutFocus({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  useLayoutEffect(() => {
    focusActiveComposer();
  }, []);
  return children;
}

function Editor(props: {
  readonly label: string;
  readonly isActive: boolean;
}): ReactNode {
  const [pickerStore] = useState(() => createComposerPickerStore());
  return (
    <ComposerPromptEditor
      ref={null}
      initialContent={{ type: "doc", content: [{ type: "paragraph" }] }}
      initialSelection={null}
      pickerStore={pickerStore}
      placeholder={props.label}
      editorClassName={undefined}
      isActive={props.isActive}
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
  );
}

function focusedEditorLabel(): string | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  return (
    active.closest("[data-composer-editor]")?.getAttribute("aria-label") ?? null
  );
}

describe("a composer that mounts active in a focused surface", () => {
  it("keeps edited text and a live caret when a parent layout focus is followed by reactivation", () => {
    const tree = (focused: boolean) => (
      <PrimaryFocusCoordinatorProvider>
        <ParentLayoutFocus>
          <Surface focused={focused} activate={() => undefined}>
            <Editor label="new" isActive={focused} />
          </Surface>
        </ParentLayoutFocus>
        <button type="button" data-testid="away-control">
          Away
        </button>
      </PrimaryFocusCoordinatorProvider>
    );
    const { container, rerender } = render(tree(true));
    const input = editableIn(container);
    const editor = editorOf(input);

    // The parent layout effect runs after the editor registers and focuses it
    // through the same registry used by real landing surfaces.
    expect(focusedEditorLabel()).toBe("new");

    typeInto(input, "alpha beta");
    act(() => {
      editor.commands.setTextSelection(6);
    });
    const textBeforeBlur = editor.getText();
    const caretBeforeBlur = editor.state.selection.from;
    expect(textBeforeBlur).toBe("alpha beta");
    expect(caretBeforeBlur).toBe(6);

    screen.getByTestId("away-control").focus();
    rerender(tree(false));
    expect(document.activeElement).toBe(screen.getByTestId("away-control"));

    rerender(tree(true));

    expect(editableIn(container)).toBe(input);
    expect(editorOf(input)).toBe(editor);
    expect(editor.getText()).toBe(textBeforeBlur);
    expect(editor.state.selection.from).toBe(caretBeforeBlur);
    expect(editor.state.selection.to).toBe(caretBeforeBlur);
    expect(focusedEditorLabel()).toBe("new");
  });

  it("holds focus after the commit that mounts its surface boundary", () => {
    render(
      <PrimaryFocusCoordinatorProvider>
        <Surface focused activate={() => undefined}>
          <Editor label="new" isActive />
        </Surface>
      </PrimaryFocusCoordinatorProvider>,
    );

    expect(focusedEditorLabel()).toBe("new");
  });

  it("takes focus from a visible unfocused partner without activating the partner's surface", () => {
    const activatePartner = vi.fn();
    const tree = (withNew: boolean) => (
      <PrimaryFocusCoordinatorProvider>
        <Surface focused={false} activate={activatePartner}>
          <Editor label="partner" isActive={false} />
        </Surface>
        {withNew ? (
          <Surface focused activate={() => undefined}>
            <Editor label="new" isActive />
          </Surface>
        ) : null}
      </PrimaryFocusCoordinatorProvider>
    );
    const view = render(tree(false));

    view.rerender(tree(true));

    expect(focusedEditorLabel()).toBe("new");
    expect(activatePartner).not.toHaveBeenCalled();
  });
});

function SelfFocusingButton(): ReactNode {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return <button ref={ref}>place focus</button>;
}

describe("a composer that turns inactive after taking focus", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function renderThenDeactivate(partnerContent: ReactNode) {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
    });
    const activateA = vi.fn();
    const tree = (aActive: boolean) => (
      <PrimaryFocusCoordinatorProvider>
        <Surface focused={aActive} activate={activateA}>
          <Editor label="A" isActive={aActive} />
        </Surface>
        <Surface focused={!aActive} activate={() => undefined}>
          {aActive ? null : partnerContent}
        </Surface>
      </PrimaryFocusCoordinatorProvider>
    );
    const view = render(tree(true));
    expect(focusedEditorLabel()).toBe("A");

    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) throw new Error("no focused element");
    act(() => {
      active.blur();
    });
    view.rerender(tree(false));
    return activateA;
  }

  it("does not take focus back from a surface that places its own focus", () => {
    const activateA = renderThenDeactivate(<SelfFocusingButton />);

    expect(activateA).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(activateA).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "place focus" }),
    );
  });

  it("does not take focus back when nothing else takes it", () => {
    const activateA = renderThenDeactivate(<p>content</p>);

    expect(focusedEditorLabel()).not.toBe("A");
    expect(activateA).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersToNextFrame();
    });
    expect(focusedEditorLabel()).not.toBe("A");
    expect(activateA).not.toHaveBeenCalled();
  });
});
