import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { useSyncExternalStore } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import {
  BOT_ID,
  OWN_LOOK,
  PLAIN_LOOK,
  signInFor,
  markChats,
  mascotMarkup,
  warmTask,
} from "@/components/task-bots/__tests__/chat-mark-fixture";
import { MarkTask } from "@/components/task-bots/__tests__/mark-task";
import type { LoadedSpriteSheet } from "@/components/task-bots/use-task-sprite-sheet-source";

const TASK_ID = "sprite-task";
const SHEET = "robots.avatars-4x2.png";
const HELD: LoadedSpriteSheet = { columns: 4, rows: 2, url: "blob:robots" };

/** The sheets held, by the task and file name a mark asked with. */
const held = vi.hoisted(() => {
  const sheets = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  return {
    sheets,
    listeners,
    key: (taskId: string | null, fileName: string) =>
      JSON.stringify([taskId, fileName]),
  };
});

vi.mock("@/components/task-bots/use-task-sprite-sheet-source", () => ({
  useTaskSpriteSheet: (taskId: string | null, fileName: string) =>
    useSyncExternalStore(
      (listener) => {
        held.listeners.add(listener);
        return () => held.listeners.delete(listener);
      },
      () => held.sheets.get(held.key(taskId, fileName)) ?? null,
    ),
}));

function hold(taskId: string): void {
  held.sheets.set(held.key(taskId, SHEET), HELD);
  for (const listener of held.listeners) listener();
}

function lookWithCell(cell: number): ChatAppearance {
  return { ...OWN_LOOK, sprite: { sheet: SHEET, cell } };
}

function drawInTask(appearance: ChatAppearance): HTMLElement {
  const handle = warmTask(TASK_ID, markChats(null));
  const { getByTestId } = render(
    <MarkTask handle={handle}>
      <BotMascot
        chatId={BOT_ID}
        appearance={appearance}
        taskId={null}
        size="sm"
      />
    </MarkTask>,
  );
  return getByTestId(`bot-mascot-${BOT_ID}`);
}

function drawsMascot(box: HTMLElement): void {
  expect(box.querySelector('svg[data-slot="bot-mascot"]')?.innerHTML).toBe(
    mascotMarkup(BOT_ID, OWN_LOOK, "sm"),
  );
  expect(box.querySelector('[data-slot="bot-sprite"]')).toBeNull();
}

afterEach(() => {
  cleanup();
  held.sheets.clear();
  coolAllEpics();
});

describe("a bot whose look names a sheet icon", () => {
  it("draws the mascot until the open task's sheet is held, then the icon's cell on the bot's colour", () => {
    const box = drawInTask(lookWithCell(5));
    drawsMascot(box);

    act(() => hold(TASK_ID));

    expect(box.querySelector('svg[data-slot="bot-mascot"]')).toBeNull();
    const icon = box.querySelector<HTMLElement>('[data-slot="bot-sprite"]');
    expect(icon?.style.getPropertyValue("--sprite-image")).toBe(
      `url("${HELD.url}")`,
    );
    expect(icon?.style.getPropertyValue("--sprite-size")).toBe("400% 200%");
    // Cell 5 of a 4 by 2 sheet: the second column of the second row.
    expect(icon?.style.getPropertyValue("--sprite-position")).toBe(
      `${String((1 / 3) * 100)}% 100%`,
    );
    expect(icon?.style.getPropertyValue("--sprite-color")).toBe(OWN_LOOK.color);
  });

  it("draws the mascot for a cell the held sheet does not have", () => {
    hold(TASK_ID);
    drawsMascot(drawInTask(lookWithCell(8)));
  });

  it("draws the icon with no task open, from the task its caller names", () => {
    hold(TASK_ID);
    const { getByTestId, rerender } = render(
      <BotMascot
        chatId={BOT_ID}
        appearance={lookWithCell(5)}
        taskId={TASK_ID}
        size="sm"
      />,
    );
    const box = getByTestId(`bot-mascot-${BOT_ID}`);
    expect(box.querySelector('[data-slot="bot-sprite"]')).not.toBeNull();

    rerender(
      <BotMascot
        chatId={BOT_ID}
        appearance={lookWithCell(5)}
        taskId={null}
        size="sm"
      />,
    );
    drawsMascot(getByTestId(`bot-mascot-${BOT_ID}`));
  });
});

const ASSISTANT = assistantTaskIdFor("user-1");
const BLUE = { mark: null, color: "#6aa7f5" };

it.each([
  ["plain for the task its caller names", ASSISTANT, null, PLAIN_LOOK],
  ["plain in the open assistant task", null, null, PLAIN_LOOK],
  ["its own look in another task", "other-task", null, null],
  ["plain in a saved colour", null, BLUE, { ...PLAIN_LOOK, color: BLUE.color }],
])("draws a bot %s", (_name, taskId, saved, drawn) => {
  signInFor("user-1");
  const plain = mascotMarkup(BOT_ID, PLAIN_LOOK, "sm");
  expect(plain.match(/fill="[^"]*"/g)).toEqual(['fill="currentColor"']);
  expect(mascotMarkup(BOT_ID, null, "sm")).not.toBe(plain);

  const { getByTestId } = render(
    <MarkTask handle={warmTask(ASSISTANT, markChats(null))}>
      <BotMascot chatId={BOT_ID} appearance={saved} taskId={taskId} size="sm" />
    </MarkTask>,
  );

  const box = getByTestId(`bot-mascot-${BOT_ID}`);
  expect(box.querySelector('svg[data-slot="bot-mascot"]')?.innerHTML).toBe(
    mascotMarkup(BOT_ID, drawn, "sm"),
  );
});
