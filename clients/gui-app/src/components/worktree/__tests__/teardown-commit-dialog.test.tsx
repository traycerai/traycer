import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { WorktreeBusyHolder } from "@traycer/protocol/framework/worktree-busy-holders";
import { TeardownCommitDialog } from "@/components/worktree/teardown-commit-dialog";
import { expectScrollableDialogLayout } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";

const HOLDER: WorktreeBusyHolder = {
  ownerRef: {
    epicId: "epic-1",
    ownerKind: "chat",
    ownerId: "chat-1",
  },
  holdKind: "chat-turn",
  activity: "working",
  label: "Planner is working",
};

describe("TeardownCommitDialog", () => {
  afterEach(() => {
    cleanup();
  });

  it("offers stop-now and cancel only on a removal gesture", () => {
    render(
      <TeardownCommitDialog
        open
        choice="remove"
        holders={[HOLDER]}
        onImmediate={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByTestId("teardown-commit-immediate")).toBeTruthy();
    expect(screen.getByTestId("teardown-commit-cancel")).toBeTruthy();
    expect(screen.getByTestId("teardown-commit-immediate").textContent).toBe(
      "Stop and remove now",
    );
    expect(screen.getByText(/if you remove it/)).toBeTruthy();
  });

  it("keeps a long holder label wrapping inside the dialog with the confirm button in the footer", () => {
    const unbrokenToken = "x".repeat(200);
    render(
      <TeardownCommitDialog
        open
        choice="submit"
        holders={[
          {
            ...HOLDER,
            label: unbrokenToken,
          },
        ]}
        onImmediate={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    const dialog = screen.getByTestId("teardown-commit-dialog");
    expectScrollableDialogLayout(dialog);
    const label = screen.getByTestId("teardown-holder-label");
    const confirm = screen.getByTestId("teardown-commit-immediate");
    const footer = confirm.closest("[data-slot='dialog-footer']");
    expect(label.textContent).toContain(unbrokenToken);
    expect(dialog.contains(label)).toBe(true);
    expect(dialog.contains(confirm)).toBe(true);
    expect(label.className).toContain("wrap-anywhere");
    expect(label.className).toContain("min-w-0");
    expect(footer).toBeTruthy();
    expect(footer?.className).toContain("flex-wrap");
    expect(footer?.className).toContain("min-w-0");
  });
});
