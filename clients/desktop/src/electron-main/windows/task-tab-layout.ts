import type {
  JsonValue,
  PerWindowSnapshot,
} from "../../ipc-contracts/window-types";
import { isRecord } from "../browser-view/guards";

function taskTabId(ref: unknown): string | null {
  return isRecord(ref) && ref.kind === "epic" && typeof ref.id === "string"
    ? ref.id
    : null;
}

function closedTaskRoute(
  route: string | null | undefined,
  openTabIds: ReadonlySet<string>,
): boolean {
  const match = route
    ?.split(/[?#]/u, 1)[0]
    .match(/^\/epics\/[^/]+\/([^/]+)\/?$/u);
  if (!match) return false;
  try {
    return !openTabIds.has(decodeURIComponent(match[1]));
  } catch {
    return false;
  }
}

function sideTaskTabId(side: unknown, ids: ReadonlySet<string>): string | null {
  if (!isRecord(side) || side.kind !== "tab") return null;
  const id = taskTabId(side.ref);
  return id !== null && ids.has(id) ? id : null;
}

function epicTabItem(id: string): JsonValue {
  return { kind: "tab", id: `tab:epic:${id}`, ref: { kind: "epic", id } };
}

function appendedItem(
  item: JsonValue,
  ids: ReadonlySet<string>,
): JsonValue | null {
  if (!isRecord(item)) return null;
  if (item.kind === "tab")
    return sideTaskTabId(item, ids) === null ? null : item;
  if (item.kind !== "split") return null;
  const left = sideTaskTabId(item.left, ids);
  const right = sideTaskTabId(item.right, ids);
  if (left !== null && right !== null) return item;
  const added = left ?? right;
  return added === null ? null : epicTabItem(added);
}

/** `into`'s strip with `from`'s items for the tabs in `ids` added at its end. */
export function appendTaskTabItems(
  into: JsonValue | null,
  from: JsonValue | null,
  ids: ReadonlySet<string>,
): JsonValue | null {
  if (!isRecord(into) || !Array.isArray(into.items)) return into;
  const items: readonly JsonValue[] =
    isRecord(from) && Array.isArray(from.items) ? from.items : [];
  const held = items.flatMap((item) => {
    const kept = appendedItem(item, ids);
    return kept === null ? [] : [kept];
  });
  return { ...into, items: [...into.items, ...held] };
}

/** The renderer can send the strip and the open tabs in either order. */
export function reconcileTaskTabLayout(
  snapshot: PerWindowSnapshot,
  openTabIds: ReadonlySet<string>,
): PerWindowSnapshot {
  const layout = snapshot.tabStripLayout;
  if (!isRecord(layout) || layout.version !== 2 || !Array.isArray(layout.items))
    return snapshot;

  const placed = new Map<string, string>();
  const keep = (side: unknown, itemId: string): boolean => {
    if (!isRecord(side) || side.kind !== "tab") return true;
    const id = taskTabId(side.ref);
    if (id === null) return true;
    if (!openTabIds.has(id) || placed.has(id)) return false;
    placed.set(id, itemId);
    return true;
  };
  const items: JsonValue[] = [];
  let activeItemId =
    typeof layout.activeItemId === "string" ? layout.activeItemId : null;
  const source: readonly JsonValue[] = layout.items;
  for (const item of source) {
    if (!isRecord(item)) {
      items.push(item);
      continue;
    }
    const itemId = typeof item.id === "string" ? item.id : "";
    if (item.kind === "split") {
      const left = keep(item.left, itemId);
      const right = keep(item.right, itemId);
      if (left && right) {
        items.push(item);
        continue;
      }
      const side = left ? item.left : right ? item.right : null;
      const ref = isRecord(side) && side.kind === "tab" ? side.ref : null;
      if (
        isRecord(ref) &&
        typeof ref.kind === "string" &&
        typeof ref.id === "string"
      ) {
        const id = `tab:${ref.kind}:${ref.id}`;
        if (ref.kind === "epic") placed.set(ref.id, id);
        items.push({ kind: "tab", id, ref: { kind: ref.kind, id: ref.id } });
        if (activeItemId === item.id) activeItemId = id;
      } else if (activeItemId === item.id) activeItemId = null;
    } else if (keep(item, itemId)) {
      items.push(item);
    } else if (item.id === activeItemId) {
      const id = taskTabId(item.ref);
      activeItemId = id === null ? null : (placed.get(id) ?? null);
    }
  }
  for (const id of openTabIds) {
    if (placed.has(id)) continue;
    items.push({
      kind: "tab",
      id: `tab:epic:${id}`,
      ref: { kind: "epic", id },
    });
  }

  // A null selection restores Home. Only an originally selected task
  // that disappeared needs the renderer's surviving-item fallback.
  if (
    typeof layout.activeItemId === "string" &&
    (activeItemId === null ||
      (activeItemId.startsWith("tab:epic:") &&
        !openTabIds.has(activeItemId.slice("tab:epic:".length))))
  ) {
    const first = items[0];
    activeItemId =
      isRecord(first) && typeof first.id === "string" ? first.id : null;
  }

  return {
    ...snapshot,
    activeTabId:
      snapshot.activeTabId !== null && openTabIds.has(snapshot.activeTabId)
        ? snapshot.activeTabId
        : null,
    ...(closedTaskRoute(snapshot.activeRoute, openTabIds)
      ? { activeRoute: null }
      : {}),
    ...(closedTaskRoute(snapshot.neutralActiveRoute, openTabIds)
      ? { neutralActiveRoute: null }
      : {}),
    tabStripLayout: {
      ...layout,
      items,
      ...(typeof layout.activeItemId === "string" ? { activeItemId } : {}),
      ...(Array.isArray(layout.activationHistory)
        ? {
            activationHistory: layout.activationHistory.filter((ref) => {
              const id = taskTabId(ref);
              return id === null || openTabIds.has(id);
            }),
          }
        : {}),
    },
  };
}
