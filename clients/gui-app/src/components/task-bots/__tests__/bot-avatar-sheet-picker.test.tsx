import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { BotAvatarSheetPicker } from "@/components/task-bots/bot-avatar-sheet-picker";

const sheet = "cats.avatars-2x2.png";
const state = vi.hoisted(() => ({
  empty: false,
  success: true,
  hostId: null as string | null,
  required: false,
  restoreWorkspace: true,
  start: vi.fn(),
}));

vi.mock("@/hooks/host/use-start-host-landing-draft", () => ({
  useStartHostLandingDraft: (
    hostId: string | null,
    required: boolean,
    options: { restoreWorkspace: boolean },
  ) => {
    state.hostId = hostId;
    state.required = required;
    state.restoreWorkspace = options.restoreWorkspace;
    return state.start;
  },
}));

vi.mock("@/components/task-bots/use-task-sprite-sheet-source", () => ({
  useTaskSpriteSheetSource: () => ({
    client: null,
    hostId: "task-host",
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
      sheets: state.empty ? [] : [{ fileName: sheet, columns: 2, rows: 2 }],
    },
    isFetching: false,
  }),
}));

beforeEach(() => {
  state.empty = false;
  state.success = true;
  state.hostId = null;
  state.start.mockReset();
  state.start.mockImplementation(() => state.success);
});
afterEach(cleanup);

it.each([true, false])(
  "starts creation from the task host with empty list=%s",
  async (empty) => {
    state.empty = empty;
    render(
      <BotAvatarSheetPicker
        taskId="task-1"
        mascot={{ mark: null, color: null }}
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Choose from avatar sheet" }),
    );
    if (!empty)
      expect(
        await screen.findByRole("button", { name: "cats 2" }),
      ).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "Create avatar sheet" }),
    );
    expect(state.hostId).toBe("task-host");
    expect(state.required).toBe(true);
    expect(state.restoreWorkspace).toBe(false);
    expect(state.start).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Create avatar sheet" }),
      ).toBeNull(),
    );
  },
);

it("keeps the picker open when starting a task fails", async () => {
  state.success = false;
  render(
    <BotAvatarSheetPicker
      taskId="task-1"
      mascot={{ mark: null, color: null }}
      disabled={false}
      onChange={vi.fn()}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Choose from avatar sheet" }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: "Create avatar sheet" }),
  );
  expect(state.start).toHaveBeenCalledOnce();
  expect(
    screen.getByRole("button", { name: "Create avatar sheet" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "cats 2" })).toBeTruthy();
});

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
