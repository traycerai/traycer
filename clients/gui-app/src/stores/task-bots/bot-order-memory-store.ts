import type { PersonalBotOrder } from "@traycer/protocol/host/organization/schemas";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { settingStorage } from "@/lib/persist/setting-storage";
import { useAuthStore } from "@/stores/auth/auth-store";

type RankKeys = ReadonlyArray<string>;

/**
 * The Bots order each person was last served for a task, on this device: a
 * task's bots can be drawn before the cloud has said how the person arranged
 * them. The latest orders are last. A task the person never arranged has none.
 */
interface BotOrderMemoryState {
  readonly orders: Readonly<Record<string, RankKeys>>;
}

const BOT_ORDER_MEMORY_PERSIST_KEY = persistKey(STORE_KEYS.botOrderMemory);

const MAX_REMEMBERED_ORDERS = 200;

const useBotOrderMemoryStore = create<BotOrderMemoryState>()(
  persist(() => ({ orders: {} }), {
    ...basePersistOptions(BOT_ORDER_MEMORY_PERSIST_KEY),
    storage: createJSONStorage(() => settingStorage),
    merge: (persisted, current) => ({
      ...current,
      orders: readPersistedOrders(persisted),
    }),
  }),
);

installCrossWindowRehydrate(
  useBotOrderMemoryStore,
  BOT_ORDER_MEMORY_PERSIST_KEY,
);

function orderKey(viewerId: string, taskId: string): string {
  return `${viewerId}:${taskId}`;
}

type ServedOrders =
  | ReadonlyArray<Pick<PersonalBotOrder, "taskId" | "entries">>
  | undefined;

/**
 * Keeps what changed from the orders served `before` to those `served` now, and
 * lets go of those that are not served any more. Another window may have kept a
 * newer order of a task that did not change here, so that one stays, as does
 * the last one of a task served neither time: a computer leaves out a task
 * whose order it has not read since it started, and tells it by nothing from
 * one it no longer serves. An order with no entries leaves nothing to remember.
 */
export function rememberBotOrders(
  viewerId: string,
  before: ServedOrders,
  served: ServedOrders,
): void {
  const { orders } = useBotOrderMemoryStore.getState();
  const was = entriesByTask(before);
  const now = entriesByTask(served);
  const changed = [...new Set([...was.keys(), ...now.keys()])]
    .filter((taskId) => !sameOrder(was.get(taskId), now.get(taskId)))
    .map((taskId) => ({ taskId, entries: now.get(taskId) ?? [] }))
    .filter(
      ({ taskId, entries }) =>
        !sameKeys(orderIn(orders, viewerId, taskId) ?? [], entries),
    );
  if (changed.length === 0) return;
  const replaced = new Set(
    changed.map(({ taskId }) => orderKey(viewerId, taskId)),
  );
  useBotOrderMemoryStore.setState({
    orders: Object.fromEntries(
      [
        ...Object.entries(orders).filter(([key]) => !replaced.has(key)),
        ...changed.flatMap(({ taskId, entries }): [string, RankKeys][] =>
          entries.length === 0 ? [] : [[orderKey(viewerId, taskId), entries]],
        ),
      ].slice(-MAX_REMEMBERED_ORDERS),
    ),
  });
}

/** The signed-in person's, `null` where this device has none of `taskId`. */
export function useRememberedBotOrder(taskId: string): RankKeys | null {
  const viewerId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  return useBotOrderMemoryStore((state) =>
    viewerId === null ? null : orderIn(state.orders, viewerId, taskId),
  );
}

function orderIn(
  orders: BotOrderMemoryState["orders"],
  viewerId: string,
  taskId: string,
): RankKeys | null {
  const key = orderKey(viewerId, taskId);
  return Object.hasOwn(orders, key) ? orders[key] : null;
}

function entriesByTask(orders: ServedOrders): ReadonlyMap<string, RankKeys> {
  return new Map(
    (orders ?? []).map(({ taskId, entries }) => [taskId, entries]),
  );
}

function sameOrder(
  left: RankKeys | undefined,
  right: RankKeys | undefined,
): boolean {
  return left !== undefined && right !== undefined && sameKeys(left, right);
}

function sameKeys(left: RankKeys, right: RankKeys): boolean {
  return (
    left.length === right.length &&
    left.every((key, index) => key === right[index])
  );
}

function readPersistedOrders(
  persisted: unknown,
): BotOrderMemoryState["orders"] {
  if (typeof persisted !== "object" || persisted === null) return {};
  const orders: unknown = Reflect.get(persisted, "orders");
  if (typeof orders !== "object" || orders === null) return {};
  const kept: Record<string, RankKeys> = {};
  const pairs: ReadonlyArray<[string, unknown]> = Object.entries(orders);
  for (const [key, entries] of pairs) {
    if (isRankKeys(entries)) kept[key] = entries;
  }
  return kept;
}

function isRankKeys(value: unknown): value is RankKeys {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}
