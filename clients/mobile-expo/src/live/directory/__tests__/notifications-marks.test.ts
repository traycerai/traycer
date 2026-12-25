import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchMarks, type MarksWatch } from "../notifications/marks";
import { noticeSession, runNoticeSession } from "../notifications/session";
import { fakeComputer, type FakeComputer } from "./support";

// The stores read `localStorage` as they load.
await vi.hoisted(() => import("./support"));
vi.mock("react-native", async () => (await import("./support")).reactNative);

const ASK = "host.notifications.indicatorState";

let made: FakeComputer;
let watched: MarksWatch[];
let endSession: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  made = fakeComputer();
  made.answer(ASK, () => ({ epics: {}, chats: {}, complete: null }));
  recordNegotiatedHostManifest(made.hostId, {
    [ASK]: { major: 1, minor: 0 },
  });
  watched = [];
  endSession = runNoticeSession(made.computer);
});

afterEach(() => {
  for (const watch of watched) watch.stop();
  endSession();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function watch(epicId: string, changed: () => void): MarksWatch {
  const marks = watchMarks(epicId, changed);
  watched.push(marks);
  return marks;
}

/** How often the marks are worked out when this many rows mount in one turn. */
async function readsFor(rows: number): Promise<number> {
  const reads = vi.spyOn(noticeSession, "get");
  const own = Array.from({ length: rows }, (_row, index) =>
    watch(`task-${index}`, () => undefined),
  );
  await Promise.resolve();
  const count = reads.mock.calls.length;
  reads.mockRestore();
  for (const marks of own) marks.stop();
  return count;
}

it("works out the marks once for all the rows that mount in a turn", async () => {
  expect(await readsFor(60)).toBe(await readsFor(1));
});

it("asks about the rows still there when the first one has left", async () => {
  watch("left", () => undefined).stop();
  watch("stays", () => undefined).setChats(["chat"]);
  await vi.advanceTimersByTimeAsync(300);
  expect(made.asked(ASK)).toEqual([
    expect.objectContaining({ epicIds: ["stays"], chatIds: ["chat"] }),
  ]);
});
