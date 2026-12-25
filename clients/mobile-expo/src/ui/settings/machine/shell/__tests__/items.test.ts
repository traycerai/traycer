import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  Items,
  itemRow,
  type ConfigurationItem,
  type ItemsSource,
} from "../items";
import { itemWriter } from "../values";

vi.mock("@react-navigation/native", () => ({}));
vi.mock("react-native", () => ({ AppState: {} }));
vi.mock("../../../cloud", () => ({ cloudCall: vi.fn() }));
vi.mock("../../fleet", () => ({ fleetOf: vi.fn() }));

const address = { kind: "variable", key: "REGION", os: null } as const;
const variable = (value: string) => ({ type: "literal", value }) as const;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function opened(rows: readonly ConfigurationItem[]) {
  const service = {
    read: vi.fn<ItemsSource["read"]>(async () => rows),
    write: vi.fn<ItemsSource["write"]>(),
  };
  return { service, items: new Items(service, () => undefined) };
}

it("keeps a saved value while reads still answer the older one", async () => {
  const old = itemRow(address, variable("eu"), 1);
  const { service, items } = opened([old]);
  service.write.mockResolvedValue({ outcome: "saved", revision: 2 });
  await items.cell.reread();
  await items.write({ address, value: variable("us"), revision: 1 });
  expect(items.cell.getSnapshot().data).toMatchObject([
    { value: variable("us"), revision: 2 },
  ]);

  const newer = itemRow(address, variable("asia"), 3);
  service.read.mockResolvedValue([newer]);
  await items.cell.reread();
  expect(items.cell.getSnapshot().data).toEqual([newer]);
});

it("keeps a removed value gone until the hold ends", async () => {
  const old = itemRow(address, variable("eu"), 1);
  const { service, items } = opened([old]);
  service.write.mockResolvedValue({ outcome: "saved", revision: null });
  await items.write({ address, value: null, revision: 1 });
  expect(items.cell.getSnapshot().data).toEqual([]);

  vi.advanceTimersByTime(60_000);
  await items.cell.reread();
  expect(items.cell.getSnapshot().data).toEqual([old]);
});

it("saves over another member's change only after naming them", async () => {
  const old = itemRow(address, variable("eu"), 1);
  const { service, items } = opened([old]);
  const write = itemWriter(items, old);
  service.write.mockResolvedValueOnce({
    outcome: "conflict",
    current: { revision: 5, changedBy: "Sam", changedAt: 0 },
  });
  expect(await write(address, variable("us"))).toBe(
    "Changed by Sam a moment ago",
  );

  service.write.mockResolvedValueOnce({ outcome: "saved", revision: 6 });
  expect(await write(address, variable("us"))).toBeNull();
  expect(service.write.mock.calls.map(([change]) => change.revision)).toEqual([
    1, 5,
  ]);
});
