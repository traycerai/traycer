import { act, cleanup, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  closeBotSettings,
  openBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { BotSettingsWindow } from "@/components/task-bots/bot-settings-window";
import {
  leaveBotUnasked,
  useUnaskedBotLeaveStore,
} from "@/stores/task-bots/unasked-bot-leave-store";

const TASK = "task-1";

vi.mock("@/components/task-bots/bot-settings-dialog", () => {
  throw new TypeError("Failed to fetch dynamically imported module");
});

afterEach(() => {
  cleanup();
  closeBotSettings();
  useUnaskedBotLeaveStore.setState({ leaves: [] });
  vi.restoreAllMocks();
});

describe("a bot's window whose code cannot load", () => {
  it("closes, gives its opener back, and drops what waited for it", async () => {
    const said = Promise.withResolvers<void>();
    vi.spyOn(toast, "error").mockImplementation(() => {
      said.resolve();
      return 1;
    });
    const release = vi.fn();
    render(
      <EpicViewTabContext value="tab-1">
        <BotSettingsWindow epicId={TASK} usageActive={false} />
      </EpicViewTabContext>,
    );
    await act(async () => {
      leaveBotUnasked({ taskId: TASK, botChatId: "bot-2", view: "archive" });
      leaveBotUnasked({ taskId: "other", botChatId: "b", view: "archive" });
      openBotSettings(TASK, "bot-1", null, release);
      await said.promise;
    });

    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Couldn't open this bot. Reload Traycer and try again.",
    );
    expect(useBotSettingsDialogStore.getState().target).toBeNull();
    expect(release).toHaveBeenCalledOnce();
    expect(
      useUnaskedBotLeaveStore.getState().leaves.map(({ taskId }) => taskId),
    ).toEqual(["other"]);
    expect(screen.queryByRole("status", { name: "Opening" })).toBeNull();
  });
});
