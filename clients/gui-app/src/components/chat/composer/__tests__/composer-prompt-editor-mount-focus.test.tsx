/**
 * A composer that mounts active inside a focused surface holds the caret once
 * the commit that mounts it has run its effects, and only it: the surface's
 * pane-focus probe has no ref until its own element attaches, so a focus
 * request that ran before then would not count the new composer as focused,
 * and the registry's inactive fallback would focus a visible partner and
 * re-activate that partner's surface.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { resetPrimaryFocusCoordinatorForTests } from "@/lib/focus/primary-focus-coordinator";
import { PrimaryFocusCoordinatorProvider } from "@/lib/focus/primary-focus-coordinator-provider";
import {
  FocusTestEditor,
  FocusTestSurface,
} from "./composer-focus-test-support";

afterEach(() => {
  cleanup();
  resetPrimaryFocusCoordinatorForTests();
});

function focusedEditorLabel(): string | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  return (
    active.closest("[data-composer-editor]")?.getAttribute("aria-label") ?? null
  );
}

describe("a composer that mounts active in a focused surface", () => {
  it("holds focus after the commit that mounts its surface boundary", () => {
    render(
      <PrimaryFocusCoordinatorProvider>
        <FocusTestSurface focused activate={() => undefined}>
          <FocusTestEditor label="new" isActive />
        </FocusTestSurface>
      </PrimaryFocusCoordinatorProvider>,
    );

    expect(focusedEditorLabel()).toBe("new");
  });

  it("takes focus from a visible unfocused partner without activating the partner's surface", () => {
    const activatePartner = vi.fn();
    const tree = (withNew: boolean) => (
      <PrimaryFocusCoordinatorProvider>
        <FocusTestSurface focused={false} activate={activatePartner}>
          <FocusTestEditor label="partner" isActive={false} />
        </FocusTestSurface>
        {withNew ? (
          <FocusTestSurface focused activate={() => undefined}>
            <FocusTestEditor label="new" isActive />
          </FocusTestSurface>
        ) : null}
      </PrimaryFocusCoordinatorProvider>
    );
    const view = render(tree(false));

    view.rerender(tree(true));

    expect(focusedEditorLabel()).toBe("new");
    expect(activatePartner).not.toHaveBeenCalled();
  });
});
