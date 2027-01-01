import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { TileHostLoadState } from "../tile-host-load-state";

afterEach(() => {
  cleanup();
  useDesktopDialogStore.setState(useDesktopDialogStore.getInitialState(), true);
});

it("reports a removed host without including the computer's name", () => {
  useDesktopDialogStore.setState({ reportIssueAvailable: true });
  render(
    <TileHostLoadState
      load={{
        kind: "dead",
        dead: { reason: "removed" },
        hostLabel: "Work laptop",
      }}
      onRetry={null}
      subject="terminal"
      testId="terminal-load"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
  expect(useDesktopDialogStore.getState().reportIssueContext?.message).toBe(
    "The host was removed from your account, so this terminal can't be loaded.",
  );
});
