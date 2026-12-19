import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { SteerSettingsConflictDialog } from "@/components/chat/segments/steer-settings-conflict-dialog";
import { expectScrollableDialogLayout } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";

const onOpenChange = vi.fn();
const onRestart = vi.fn();

function renderDialog() {
  render(
    <SteerSettingsConflictDialog
      open
      agentSwitch={null}
      onWait={null}
      onOpenChange={onOpenChange}
      onRestart={onRestart}
      reasons={["settings"]}
      changed={["model"]}
      waiting={null}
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
        agentSwitch={null}
        onWait={null}
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={["harness", "settings", "images", "slash_command", "skills"]}
        changed={[]}
        waiting={null}
      />,
    );

    expect(screen.getByRole("dialog").textContent).toContain(
      [
        "This agent can't take a message while its turn is running.",
        "This message uses different settings.",
        "This agent can't take images while its turn is running.",
        "A slash command can't run inside a turn that is already running.",
        "A skill can't be added to a turn that is already running.",
        "It waits for the current turn to end. Ending the turn sends it.",
      ].join(" "),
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
      "The current turn uses a different model, so this message waits for it to end. Ending the turn sends it under the new settings.",
    );
    expect(
      screen.getByTestId("steer-settings-conflict-confirm").textContent,
    ).toBe("End turn and send");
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
        agentSwitch={null}
        onWait={null}
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={["settings"]}
        changed={[]}
        waiting={null}
      />,
    );

    const text = screen.getByRole("dialog").textContent;
    expect(text).toContain(
      "The current turn uses different settings, so this message waits for it to end.",
    );
    expect(text).not.toContain("these settings");
  });
});

describe("<SteerSettingsConflictDialog /> waiting modes", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders send_now copy with default reason and optional heldReason / mayEndTurn", () => {
    const { rerender } = render(
      <SteerSettingsConflictDialog
        open
        agentSwitch={null}
        onWait={null}
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={[]}
        changed={[]}
        waiting={{ kind: "send_now", heldReason: null, mayEndTurn: false }}
      />,
    );

    expect(screen.getByText("Send now?")).toBeDefined();
    expect(screen.getByRole("dialog").textContent).toContain(
      "This message is queued for the next turn. Try sending it during this turn instead?",
    );
    expect(screen.getByRole("dialog").textContent).not.toContain(
      "Sending now may end the current turn.",
    );
    expect(
      screen.getByTestId("steer-settings-conflict-confirm").textContent,
    ).toBe("Send now");
    expect(screen.getByRole("button", { name: /^wait/i })).toBeDefined();

    rerender(
      <SteerSettingsConflictDialog
        open
        agentSwitch={null}
        onWait={null}
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={[]}
        changed={[]}
        waiting={{
          kind: "send_now",
          heldReason: "The turn was busy.",
          mayEndTurn: true,
        }}
      />,
    );

    expect(screen.getByRole("dialog").textContent).toContain(
      "The turn was busy. Try sending it during this turn instead? Sending now may end the current turn.",
    );
  });

  it("renders explain copy with only Wait and no confirm button", () => {
    const { rerender } = render(
      <SteerSettingsConflictDialog
        open
        agentSwitch={null}
        onWait={null}
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={["harness"]}
        changed={[]}
        waiting={{ kind: "explain", heldReason: null }}
      />,
    );

    expect(screen.getByText("Waiting for the current turn")).toBeDefined();
    expect(screen.getByRole("dialog").textContent).toContain(
      "This agent can't take a message while its turn is running. It will be sent when the turn ends.",
    );
    expect(screen.getByRole("button", { name: /^wait/i })).toBeDefined();
    expect(screen.queryByTestId("steer-settings-conflict-confirm")).toBeNull();

    rerender(
      <SteerSettingsConflictDialog
        open
        agentSwitch={null}
        onWait={null}
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={[]}
        changed={[]}
        waiting={{ kind: "explain", heldReason: "Queued by host." }}
      />,
    );

    expect(screen.getByRole("dialog").textContent).toContain(
      "Queued by host. It will be sent when the turn ends.",
    );
  });
});

describe("<SteerSettingsConflictDialog /> keyboard and press guard", () => {
  beforeEach(() => {
    onOpenChange.mockReset();
    onRestart.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("activates Wait on Enter when Wait is focused and does not call onRestart", async () => {
    const user = userEvent.setup();
    renderDialog();

    const waitButton = screen.getByRole("button", { name: /^wait/i });
    expect(document.activeElement).toBe(waitButton);

    await user.keyboard("{Enter}");
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onRestart).not.toHaveBeenCalled();
  });

  it("activates confirm on Enter when confirm is focused and Escape waits", async () => {
    const user = userEvent.setup();
    renderDialog();

    const waitButton = screen.getByRole("button", { name: /^wait/i });
    const confirm = screen.getByRole("button", {
      name: /^end turn and send$/i,
    });

    expect(document.activeElement).toBe(waitButton);
    await user.tab();
    expect(document.activeElement).toBe(confirm);

    await user.keyboard("{Enter}");
    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();

    onRestart.mockReset();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(waitButton);

    await user.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onRestart).not.toHaveBeenCalled();
  });

  it("ignores a pointerdown + click on confirm within 500 ms of opening and acts after 500 ms", () => {
    let now = 1000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    renderDialog();

    const confirm = screen.getByTestId("steer-settings-conflict-confirm");

    now = 1499;
    fireEvent.pointerDown(confirm);
    fireEvent.click(confirm, { detail: 1 });
    expect(onRestart).not.toHaveBeenCalled();

    now = 1500;
    fireEvent.pointerDown(confirm);
    fireEvent.click(confirm, { detail: 1 });
    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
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
        agentSwitch={null}
        onWait={null}
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={["settings"]}
        changed={["model", "reasoning effort"]}
        runsNext
        waiting={null}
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
    ).toBe("Send");
    expect(screen.getByRole("button", { name: /^cancel/i })).toBeDefined();
    expect(screen.queryByRole("button", { name: /^wait/i })).toBeNull();
  });
});

describe("<SteerSettingsConflictDialog /> for a message that ends the turn", () => {
  beforeEach(() => {
    onOpenChange.mockReset();
    onRestart.mockReset();
    useSettingsStore.setState({ askBeforeEndingTurn: true });
  });

  afterEach(() => {
    cleanup();
  });

  function renderEnding(agentSwitch: { from: string; to: string } | null) {
    const onWait = vi.fn();
    render(
      <SteerSettingsConflictDialog
        open
        agentSwitch={agentSwitch}
        onWait={onWait}
        onOpenChange={onOpenChange}
        onRestart={onRestart}
        reasons={["settings"]}
        changed={agentSwitch === null ? ["model"] : ["agent"]}
        waiting={null}
      />,
    );
    return { onWait };
  }

  it("names the agent the turn would switch to", () => {
    renderEnding({ from: "claude", to: "codex" });

    expect(
      screen.getByText("End the current turn and switch to Codex?"),
    ).toBeDefined();
    expect(screen.getByRole("dialog").textContent).toContain(
      "The current turn is running on Claude Code, so this message waits for it to end. Ending the turn sends it on Codex.",
    );
  });

  it("names Esc on Wait only where Esc answers as Wait does", () => {
    renderEnding(null);
    expect(screen.getByRole("button", { name: /^wait/i }).textContent).toBe(
      "Wait",
    );
    cleanup();

    renderDialog();
    expect(screen.getByRole("button", { name: /^wait/i }).textContent).toBe(
      "Wait (esc)",
    );
  });

  it("turns the question off only when the person confirms with the box ticked", async () => {
    const user = userEvent.setup();
    const { onWait } = renderEnding(null);

    await user.click(screen.getByTestId("steer-settings-conflict-dont-ask"));
    await user.click(screen.getByRole("button", { name: /^wait/i }));
    expect(onWait).toHaveBeenCalledTimes(1);
    expect(useSettingsStore.getState().askBeforeEndingTurn).toBe(true);

    fireEvent.click(screen.getByTestId("steer-settings-conflict-confirm"));
    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(useSettingsStore.getState().askBeforeEndingTurn).toBe(false);
  });
});
