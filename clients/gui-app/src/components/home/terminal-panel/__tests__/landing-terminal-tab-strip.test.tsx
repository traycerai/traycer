import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LandingTerminalTabStrip } from "../landing-terminal-tab-strip";
import type { LandingTerminalTabRef } from "@/stores/home/landing-panel-store";

const tab: LandingTerminalTabRef = {
  kind: "terminal",
  instanceId: "terminal-1",
  sessionId: "session-1",
  hostId: "host-1",
  cwd: "/work",
  name: "shell",
  titleSource: "manual",
};

function mountStrip(activeInstanceId: string) {
  const activate = vi.fn();
  const close = vi.fn();
  const dismiss = vi.fn();
  const rename = vi.fn();
  const strip = (canRename: boolean) => (
    <TooltipProvider>
      <LandingTerminalTabStrip
        tabs={[tab]}
        placeholder={{ instanceId: "placeholder-1", index: 1 }}
        activeInstanceId={activeInstanceId}
        addTooltip="New tab"
        onAdd={null}
        onActivate={activate}
        onClose={close}
        onDismissPlaceholder={dismiss}
        onCloseAll={() => undefined}
        onRename={rename}
        canRename={() => canRename}
        terminalViewModels={{}}
        browserViewModels={{}}
      />
    </TooltipProvider>
  );
  const view = render(strip(true));
  return {
    activate,
    close,
    dismiss,
    rename,
    revokeRename: () => view.rerender(strip(false)),
  };
}

describe("LandingTerminalTabStrip", () => {
  afterEach(cleanup);

  it.each([
    { name: "Close shell", row: "terminal-1", key: "{Enter}" },
    { name: "Close shell", row: "terminal-1", key: "[Space]" },
    { name: "Close New tab", row: "placeholder-1", key: "{Enter}" },
    { name: "Close New tab", row: "placeholder-1", key: "[Space]" },
  ])(
    "closes $row without activating it via $key",
    async ({ name, row, key }) => {
      const { activate, close, dismiss } = mountStrip(
        row === tab.instanceId ? "placeholder-1" : tab.instanceId,
      );
      const button = screen.getByRole("button", { name });
      button.focus();
      await userEvent.setup().keyboard(key);

      expect(activate).not.toHaveBeenCalled();
      if (row === "terminal-1") {
        expect(close).toHaveBeenCalledExactlyOnceWith(tab);
        expect(dismiss).not.toHaveBeenCalled();
      } else {
        expect(dismiss).toHaveBeenCalledOnce();
        expect(close).not.toHaveBeenCalled();
      }
    },
  );

  it.each(["Enter", "blur"])(
    "keeps an open terminal rename draft when permission is lost before %s",
    (action) => {
      const { rename, revokeRename } = mountStrip(tab.instanceId);
      fireEvent.contextMenu(
        screen.getByTestId("landing-terminal-tab-terminal-1"),
      );
      fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
      const input = screen.getByRole<HTMLInputElement>("textbox", {
        name: "Rename tab",
      });
      fireEvent.change(input, { target: { value: "unsent title" } });
      revokeRename();
      if (action === "blur") fireEvent.blur(input);
      else fireEvent.keyDown(input, { key: "Enter" });

      expect(
        screen.getByRole<HTMLInputElement>("textbox", { name: "Rename tab" })
          .value,
      ).toBe("unsent title");
      expect(rename).not.toHaveBeenCalled();
    },
  );
});
