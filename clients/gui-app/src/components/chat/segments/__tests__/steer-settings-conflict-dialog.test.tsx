import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SteerSettingsConflictDialog } from "@/components/chat/segments/steer-settings-conflict-dialog";
import { expectScrollableDialogLayout } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";

const onOpenChange = vi.fn();
const onRestart = vi.fn();

function renderDialog() {
  render(
    <SteerSettingsConflictDialog
      open
      onOpenChange={onOpenChange}
      onRestart={onRestart}
      reasons={["settings"]}
      changed={["model"]}
    />,
  );
}

describe("<SteerSettingsConflictDialog /> reasons", () => {
  afterEach(() => {
    cleanup();
  });

  it("names every reason the turn would end for", () => {
    render(
      <SteerSettingsConflictDialog
        open
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={["harness", "settings", "images", "slash_command", "skills"]}
        changed={[]}
      />,
    );

    expect(screen.getByRole("dialog").textContent).toContain(
      [
        "This agent can't take a message while its turn is running.",
        "This message uses different settings.",
        "This agent can't take images while its turn is running.",
        "A slash command can't run inside a turn that is already running.",
        "A skill can't be added to a turn that is already running.",
        "It waits for the current turn to end. Ending the turn now sends it at once.",
      ].join(" "),
    );
  });

  it("renders the missed_turn and next_turn waiting sentences", () => {
    const { rerender } = render(
      <SteerSettingsConflictDialog
        open
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={["missed_turn"]}
        changed={[]}
      />,
    );

    expect(screen.getByRole("dialog").textContent).toContain(
      "This message missed the turn it was aimed at. It waits for the current turn to end. Ending the turn now sends it at once.",
    );

    rerender(
      <SteerSettingsConflictDialog
        open
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={["next_turn"]}
        changed={[]}
      />,
    );

    expect(screen.getByRole("dialog").textContent).toContain(
      "This message was sent to run after the current turn. It waits for the current turn to end. Ending the turn now sends it at once.",
    );
  });

  it("keeps the settings wording for a settings change alone", () => {
    renderDialog();

    expect(
      screen.getByText("End the current turn to send with new settings?"),
    ).toBeDefined();
    expectScrollableDialogLayout(
      screen.getByTestId("steer-settings-conflict-dialog"),
    );
    expect(screen.getByRole("dialog").textContent).toContain(
      "The current turn is running with different model, so this message waits for it to end. Ending the turn now sends it at once, under the new settings.",
    );
  });
});

describe("<SteerSettingsConflictDialog /> unnamed settings", () => {
  afterEach(() => {
    cleanup();
  });

  it("does not name settings it cannot list", () => {
    render(
      <SteerSettingsConflictDialog
        open
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={["settings"]}
        changed={[]}
      />,
    );

    const text = screen.getByRole("dialog").textContent;
    expect(text).toContain(
      "The current turn is running with different settings, so this message waits for it to end.",
    );
    expect(text).not.toContain("these settings");
  });
});

describe("<SteerSettingsConflictDialog /> keyboard navigation", () => {
  beforeEach(() => {
    onOpenChange.mockReset();
    onRestart.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("confirms end turn and send with Enter", () => {
    renderDialog();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });

    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("also confirms with the originating Cmd+Enter chord", () => {
    renderDialog();

    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "Enter",
      metaKey: true,
    });

    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("ignores held-key Enter repeats", () => {
    renderDialog();

    fireEvent.keyDown(screen.getByRole("dialog"), {
      key: "Enter",
      repeat: true,
    });

    expect(onRestart).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("ignores Enter while an IME composition is active", () => {
    renderDialog();

    screen.getByRole("dialog").dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
        isComposing: true,
      }),
    );

    expect(onRestart).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("keeps both actions reachable by keyboard and Escape waits", async () => {
    const user = userEvent.setup();
    renderDialog();

    const waitButton = screen.getByRole("button", { name: /^wait/i });
    const confirm = screen.getByRole("button", {
      name: /^end turn and send/i,
    });

    expect(document.activeElement).toBe(waitButton);
    await user.tab();
    expect(document.activeElement).toBe(confirm);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(waitButton);

    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onRestart).not.toHaveBeenCalled();
  });

  it("calls onRestart for End turn and send and onOpenChange(false) for Wait", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(
      screen.getByRole("button", { name: /^end turn and send/i }),
    );
    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();

    onRestart.mockReset();
    await user.click(screen.getByRole("button", { name: /^wait/i }));
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onRestart).not.toHaveBeenCalled();
  });
});

describe("<SteerSettingsConflictDialog /> for a person's own send", () => {
  afterEach(() => {
    cleanup();
  });

  it("says the message runs next, under the new settings, and confirms with Send", () => {
    render(
      <SteerSettingsConflictDialog
        open
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={["settings"]}
        changed={["model", "reasoning effort"]}
        runsNext
      />,
    );

    expect(screen.getByText("Send this after the current turn?")).toBeDefined();
    expect(screen.getByRole("dialog").textContent).toContain(
      "The current turn is running with different model, reasoning effort, so this message can't join it. It will run next, under the new settings.",
    );
    expect(screen.getByRole("dialog").textContent).not.toContain(
      "End the current turn",
    );
    expect(
      screen.getByTestId("steer-settings-conflict-confirm").textContent,
    ).toMatch(/^Send/);
    expect(
      screen.getByTestId("steer-settings-conflict-confirm").textContent,
    ).not.toContain("End turn");
    expect(screen.getByRole("button", { name: /^cancel/i })).toBeDefined();
    expect(screen.queryByRole("button", { name: /^wait/i })).toBeNull();
  });

  it("keeps the end-the-turn wording when the send is not the person's own", () => {
    render(
      <SteerSettingsConflictDialog
        open
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={["settings"]}
        changed={["model"]}
        runsNext={false}
      />,
    );

    expect(
      screen.getByText("End the current turn to send with new settings?"),
    ).toBeDefined();
    expect(
      screen.getByTestId("steer-settings-conflict-confirm").textContent,
    ).toContain("End turn");
  });
});
