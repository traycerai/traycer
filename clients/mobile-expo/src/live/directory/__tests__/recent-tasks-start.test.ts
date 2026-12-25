import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recentTasks, savedRecentTasks } from "../recent-tasks";
import type { RecentTasks } from "../recent-tasks";
import type { Answer } from "../rpc";
import { fakeComputer, listTask, storage, taskPage } from "./support";

// The stores read `localStorage` as they load.
await vi.hoisted(() => import("./support"));
vi.mock("react-native", async () => (await import("./support")).reactNative);
// Vitest finds no named export on the app's stub, so this loads the icons.
vi.mock(
  "lucide-react",
  () =>
    import(
      "../../../../../gui-app/node_modules/lucide-react/dist/esm/lucide-react.mjs" as string
    ),
);

type Page = Answer<"epic.listTasks">;

const all = ["a", "b", "c"];
const whole = taskPage(
  all.map((id, index) => listTask(id, 10 + index, {})),
  {},
);
/** What a computer answers at once, before the cloud has. */
const own = (ids: readonly string[]) =>
  taskPage(
    ids.map((id) => listTask(id, 20, {})),
    {
      completeness: {
        cloudPage: "pending",
        facets: "partial",
        localRows: ids.length === 0 ? "none" : "present",
        sort: "loaded-union",
      },
    },
  );
const lost = (): Page => {
  throw new Error("Lost.");
};
const idsOf = (items: RecentTasks["items"] | null) =>
  (items ?? []).map(({ row }) => row.id).sort();

/** Starts the app on a new connection whose reads go as `answers` say. */
async function start(answers: readonly (() => Page)[]) {
  const made = fakeComputer();
  let asked = 0;
  made.answer("epic.listTasks", () => {
    const answer = answers[Math.min(asked, answers.length - 1)];
    asked += 1;
    return answer();
  });
  const list = recentTasks(made.computer);
  const shown = [idsOf(list.get().items)];
  const stop = list.subscribe(() => shown.push(idsOf(list.get().items)));
  await vi.advanceTimersByTimeAsync(10_000);
  stop();
  return { list, shown };
}

beforeEach(async () => {
  vi.useFakeTimers();
  storage.clear();
  await start([() => whole]);
  expect(idsOf(savedRecentTasks("me"))).toEqual(all);
});
afterEach(() => {
  vi.useRealTimers();
});

it.each([
  ["no read succeeds", [lost], "failed"],
  ["only the computer's own rows arrive", [() => own([]), lost], "ready"],
  [
    "the cloud answers after the computer",
    [() => own([]), () => whole],
    "ready",
  ],
] as const)(
  "never empties the list it had last time: %s",
  async (_name, answers, status) => {
    const { list, shown } = await start(answers);
    expect(new Set(shown.map(String))).toEqual(new Set([String(all)]));
    expect(list.get().status).toBe(status);
    expect(idsOf(savedRecentTasks("me"))).toEqual(all);
  },
);

it("adds the computer's own rows to the ones it had last time", async () => {
  const { list } = await start([() => own(["new"]), lost]);
  expect(idsOf(list.get().items)).toEqual([...all, "new"]);
});

it("takes the cloud's word that a task is gone", async () => {
  const { list } = await start([() => taskPage([listTask("a", 10, {})], {})]);
  expect(idsOf(list.get().items)).toEqual(["a"]);
});
