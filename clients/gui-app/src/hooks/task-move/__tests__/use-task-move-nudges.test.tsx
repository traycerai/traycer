import { renderHook, type RenderHookResult } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { useMoveNudges } from "@/hooks/task-move/use-task-move-nudges";

const MOVE_ID = "11111111-1111-4111-8111-111111111111";
const AGENT_HOSTS = new Map([
  ["c1", "src-a"],
  ["c2", "src-b"],
]);

const BASE: TaskMove = {
  moveId: MOVE_ID,
  from: { kind: "personal", userId: "u1" },
  to: { kind: "team", environmentId: "e1" },
  targetHostId: "target",
  state: "preparing",
  endReason: null,
  chats: [],
  folders: [],
};

function move(
  state: TaskMove["state"],
  chats: readonly [
    TaskMove["chats"][number]["state"],
    TaskMove["chats"][number]["state"],
  ],
): TaskMove {
  return {
    ...BASE,
    state,
    chats: [
      { chatId: "c1", state: chats[0] },
      { chatId: "c2", state: chats[1] },
    ],
  };
}

type Props = { move: TaskMove | null; readAt: number };

describe("useMoveNudges", () => {
  const nudge = vi.fn<(hostIds: ReadonlyArray<string>) => void>();
  const sent = () => nudge.mock.calls.map((call) => [...call[0]].sort());
  let view: RenderHookResult<void, Props>;
  function mount(initial: Props) {
    return renderHook(
      (props: Props) =>
        useMoveNudges({
          move: props.move,
          readAt: props.readAt,
          agentHosts: AGENT_HOSTS,
          hidden: false,
          nudge,
        }),
      { initialProps: initial },
    );
  }
  /** One read of the move, 2 seconds after the last, as the poll does. */
  function poll(next: TaskMove | null) {
    vi.advanceTimersByTime(2_000);
    view.rerender({ move: next, readAt: Date.now() });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    nudge.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("asks every computer at once when the move is first read", () => {
    view = mount({
      move: move("preparing", ["pending", "pending"]),
      readAt: 1,
    });
    expect(sent()).toEqual([["src-a", "src-b", "target"]]);
  });

  it("asks again every 5 seconds only the computers that owe a step, and stops when none does", () => {
    const waiting = move("preparing", ["published", "pending"]);
    view = mount({ move: waiting, readAt: 1 });
    nudge.mockClear();
    poll(waiting);
    poll(waiting);
    expect(sent()).toEqual([]);
    poll(waiting);
    // src-b has not published; the target has an agent to copy; src-a owes nothing.
    expect(sent()).toEqual([["src-b", "target"]]);
    const settled = move("preparing", ["adopted", "adopted"]);
    // The change itself reaches every computer once the limit allows it.
    for (let i = 0; i < 4; i += 1) poll(settled);
    nudge.mockClear();
    for (let i = 0; i < 6; i += 1) poll(settled);
    expect(sent()).toEqual([]);
  });

  it("does not ask a source whose agents are all published while preparing", () => {
    const published = move("preparing", ["published", "published"]);
    view = mount({ move: published, readAt: 1 });
    nudge.mockClear();
    for (let i = 0; i < 6; i += 1) poll(published);
    for (const hosts of sent()) expect(hosts).toEqual(["target"]);
  });

  it("asks every computer once at committed and once at done", () => {
    view = mount({ move: move("preparing", ["copied", "copied"]), readAt: 1 });
    nudge.mockClear();
    const committed = move("committed", ["copied", "copied"]);
    poll(committed);
    poll(committed);
    poll(committed);
    poll(committed);
    expect(sent()).toEqual([["src-a", "src-b", "target"]]);
    nudge.mockClear();
    vi.advanceTimersByTime(5_000);
    const done = move("done", ["adopted", "adopted"]);
    poll(done);
    poll(done);
    expect(sent()).toEqual([["src-a", "src-b", "target"]]);
  });

  it("never asks a computer twice within 5 seconds, then sends what was held back", () => {
    const first = move("preparing", ["pending", "pending"]);
    view = mount({ move: first, readAt: 1 });
    nudge.mockClear();
    poll(move("preparing", ["published", "pending"]));
    expect(sent()).toEqual([]);
    poll(move("preparing", ["published", "pending"]));
    poll(move("preparing", ["published", "pending"]));
    expect(sent()).toEqual([["src-a", "src-b", "target"]]);
  });
});
