import { afterEach, describe, expect, it, vi } from "vitest";
import {
  focusActiveComposer,
  focusRegisteredActiveComposer,
  focusRegisteredComposerSurface,
  registerComposerFocus,
} from "../composer-focus-registry";
import {
  hasPrimaryFocusIntent,
  reconcilePrimaryFocus,
  requestPrimaryFocus,
  resetPrimaryFocusCoordinatorForTests,
} from "@/lib/focus/primary-focus-coordinator";

afterEach(() => {
  resetPrimaryFocusCoordinatorForTests();
});

describe("composer-focus-registry", () => {
  it("does not fall back to an unfocused split partner when the active claim is stale", () => {
    const activeFocus = vi.fn();
    const inactiveSplitFocus = vi.fn();
    const unregisterActive = registerComposerFocus(
      "pane-a",
      {
        focus: activeFocus,
        containsActiveElement: () => false,
        isEligible: () => true,
      },
      true,
      () => false,
    );
    const unregisterInactive = registerComposerFocus(
      "pane-b",
      {
        focus: inactiveSplitFocus,
        containsActiveElement: () => false,
        isEligible: () => true,
      },
      false,
      () => false,
    );

    try {
      expect(focusActiveComposer()).toBe(false);
      expect(activeFocus).not.toHaveBeenCalled();
      expect(inactiveSplitFocus).not.toHaveBeenCalled();
    } finally {
      unregisterActive();
      unregisterInactive();
    }
  });

  it("focuses an inactive fallback only when its own surface is focused", () => {
    const unfocusedPartner = vi.fn();
    const focusedFallback = vi.fn();
    const unregisterUnfocused = registerComposerFocus(
      "pane-b",
      {
        focus: unfocusedPartner,
        containsActiveElement: () => false,
        isEligible: () => true,
      },
      false,
      () => false,
    );
    const unregisterFocused = registerComposerFocus(
      "pane-a",
      {
        focus: focusedFallback,
        containsActiveElement: () => false,
        isEligible: () => true,
      },
      false,
      () => true,
    );

    try {
      expect(focusActiveComposer()).toBe(true);
      expect(focusedFallback).toHaveBeenCalledTimes(1);
      expect(unfocusedPartner).not.toHaveBeenCalled();
      expect(focusRegisteredActiveComposer()).toBe(false);
    } finally {
      unregisterUnfocused();
      unregisterFocused();
    }
  });

  it("cancels a pending composer intent when that composer re-registers as inactive", () => {
    const focus = vi.fn();
    const unregisterActive = registerComposerFocus(
      "pane-a",
      {
        focus,
        containsActiveElement: () => false,
        isEligible: () => true,
      },
      true,
      () => true,
    );

    requestPrimaryFocus({ kind: "composer", surfaceId: "pane-a" });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(
      hasPrimaryFocusIntent(
        (target) => target.kind === "composer" && target.surfaceId === "pane-a",
      ),
    ).toBe(true);

    unregisterActive();
    const unregisterInactive = registerComposerFocus(
      "pane-a",
      {
        focus,
        containsActiveElement: () => false,
        isEligible: () => true,
      },
      false,
      () => false,
    );

    try {
      expect(
        hasPrimaryFocusIntent(
          (target) =>
            target.kind === "composer" && target.surfaceId === "pane-a",
        ),
      ).toBe(false);
      expect(reconcilePrimaryFocus()).toBe(false);
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      unregisterInactive();
    }
  });

  it("focuses only the requested active composer surface when another active surface is registered ahead of it", () => {
    const inlineEditFocus = vi.fn();
    const owningComposerFocus = vi.fn();
    const unregisterInlineEdit = registerComposerFocus(
      "inline-edit",
      {
        focus: inlineEditFocus,
        containsActiveElement: () => false,
        isEligible: () => true,
      },
      true,
      () => true,
    );
    const unregisterOwning = registerComposerFocus(
      "owning-composer",
      {
        focus: owningComposerFocus,
        containsActiveElement: () => false,
        isEligible: () => true,
      },
      true,
      () => true,
    );
    const unregisterInactive = registerComposerFocus(
      "inactive-partner",
      {
        focus: vi.fn(),
        containsActiveElement: () => false,
        isEligible: () => true,
      },
      false,
      () => true,
    );
    const unregisterStale = registerComposerFocus(
      "stale-active",
      {
        focus: vi.fn(),
        containsActiveElement: () => false,
        isEligible: () => true,
      },
      true,
      () => false,
    );

    try {
      expect(focusRegisteredComposerSurface("owning-composer")).toBe(true);
      expect(owningComposerFocus).toHaveBeenCalledTimes(1);
      expect(inlineEditFocus).not.toHaveBeenCalled();

      expect(focusRegisteredComposerSurface("inactive-partner")).toBe(false);
      expect(focusRegisteredComposerSurface("stale-active")).toBe(false);
    } finally {
      unregisterInlineEdit();
      unregisterOwning();
      unregisterInactive();
      unregisterStale();
    }
  });
});
