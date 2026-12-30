import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { BotAvatarSheetPicker } from "@/components/task-bots/bot-avatar-sheet-picker";

const sheet = "cats.avatars-2x2.png";

vi.mock("@/components/task-bots/use-task-sprite-sheet-source", () => ({
  useTaskSpriteSheetSource: () => ({
    client: null,
    environmentId: "personal-1",
    supported: true,
  }),
  useTaskSpriteSheet: () => ({
    columns: 2,
    rows: 2,
    url: "blob:cats",
  }),
}));

vi.mock("@/hooks/environment/use-sprite-sheet-queries", () => ({
  useSpriteSheetsListQuery: () => ({
    data: {
      outcome: "listed",
      sheets: [{ fileName: sheet, columns: 2, rows: 2 }],
    },
    isFetching: false,
  }),
}));

afterEach(cleanup);

it("chooses a sheet cell while retaining the bot's mascot", async () => {
  const mascot: ChatAppearance = {
    mark: { kind: "mascot", shape: "cat" },
    color: "#e5484d",
    eyewear: "glasses",
    accessory: "hat",
    createdColor: "#123456",
  };
  const onChange = vi.fn();
  render(
    <BotAvatarSheetPicker
      taskId="task-1"
      mascot={mascot}
      disabled={false}
      onChange={onChange}
    />,
  );

  fireEvent.click(
    screen.getByRole("button", { name: "Choose from avatar sheet" }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "cats 2" }));

  expect(onChange).toHaveBeenCalledOnce();
  expect(onChange).toHaveBeenCalledWith({
    ...mascot,
    sprite: { sheet, cell: 1 },
  });
});
