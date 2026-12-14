import type {
  DevicePreferenceList,
  DevicePreferenceListItem,
} from "@traycer-clients/shared/device-preference-operations";

interface ListSpec {
  /** The state field that holds the list. */
  readonly field: string;
  readonly cap: number;
  /** Where a new item goes; the far end is the oldest. */
  readonly at: "start" | "end";
  /** `evict`: the oldest leaves to make room. `refuse`: a full list takes nothing. */
  readonly whenFull: "evict" | "refuse";
  /** `move`: adding an item already held moves it to the new end. */
  readonly whenHeld: "move" | "keep";
}

// Membership switches have no eviction or recency behavior.
const membership = {
  cap: Infinity,
  at: "end",
  whenFull: "refuse",
  whenHeld: "keep",
} as const;

/** The cap, position and identity of every operation-managed device list. */
export const DEVICE_PREFERENCE_LISTS: Readonly<
  Record<DevicePreferenceList, ListSpec>
> = {
  "worktree-tiers": { ...membership, field: "tierFilters" },
  "folded-sections": { ...membership, field: "foldedSectionKeys" },
  "notification-categories": { ...membership, field: "categories" },
  "palette-recents": {
    field: "recentIds",
    cap: 8,
    at: "start",
    whenFull: "evict",
    whenHeld: "move",
  },
  "palette-pins": {
    field: "pinnedIds",
    cap: 5,
    at: "end",
    whenFull: "refuse",
    whenHeld: "keep",
  },
  "update-banner-dismissed": {
    field: "landingDismissedAttemptIds",
    cap: 32,
    at: "end",
    whenFull: "evict",
    whenHeld: "keep",
  },
  "browser-dev-origins": {
    field: "browserDevOrigins",
    cap: 50,
    at: "end",
    whenFull: "evict",
    whenHeld: "keep",
  },
};

/** Two recent searches are one when their query and scope match. */
function sameItem(
  left: DevicePreferenceListItem,
  right: DevicePreferenceListItem,
): boolean {
  if (typeof left === "string" || typeof right === "string") {
    return left === right;
  }
  if (left.query !== right.query) return false;
  return left.scope.kind === "bot"
    ? right.scope.kind === "bot" && left.scope.botId === right.scope.botId
    : right.scope.kind === "all";
}

export type ListAddResult<T> =
  | { readonly kind: "applied"; readonly list: readonly T[] }
  | { readonly kind: "unchanged" }
  | { readonly kind: "refused"; readonly reason: string };

export const LIST_FULL = "list-full";

export function addToDeviceList<T extends DevicePreferenceListItem>(
  list: readonly T[],
  item: T,
  name: DevicePreferenceList,
): ListAddResult<T> {
  const spec = DEVICE_PREFERENCE_LISTS[name];
  const held = list.some((entry) => sameItem(entry, item));
  if (held && spec.whenHeld === "keep") return { kind: "unchanged" };
  const without = list.filter((entry) => !sameItem(entry, item));
  if (!held && spec.whenFull === "refuse" && without.length >= spec.cap) {
    return { kind: "refused", reason: LIST_FULL };
  }
  const next =
    spec.at === "start"
      ? [item, ...without].slice(0, spec.cap)
      : [...without, item].slice(-spec.cap);
  return { kind: "applied", list: next };
}

export function removeFromDeviceList<T extends DevicePreferenceListItem>(
  list: readonly T[],
  item: T,
): readonly T[] {
  const next = list.filter((entry) => !sameItem(entry, item));
  return next.length === list.length ? list : next;
}

// A second window can have unticked another environment since the menu opened.
export function changeEnvironmentTick(
  excluded: readonly string[],
  id: string,
  ticked: boolean,
  visibleIds: readonly string[],
): readonly string[] {
  if (ticked) return excluded.filter((entry) => entry !== id);
  const hidden = new Set(excluded);
  if (
    hidden.has(id) ||
    !visibleIds.some((entry) => entry !== id && !hidden.has(entry))
  )
    return excluded;
  return [...excluded, id];
}
