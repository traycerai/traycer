import type { ArchivedBotPreviewRow } from "@traycer/protocol/host/epic/archived-bot-preview";
import {
  createArchiveBotSession,
  type BotPreviewSource,
  type BotPreviewSurface,
} from "./archive-bot-session";
import {
  ARCHIVED_THREAD_PREVIEW_MAX_GROUPS,
  ARCHIVED_THREAD_PREVIEW_PAGE_ROWS,
  previewArchivedThreadsAnswerForRequest,
  type ArchivedThreadPreviewParent as Parent,
  type ArchivedThreadPreviewRow as Row,
  type PreviewArchivedThreadsRequest as Request,
  type PreviewArchivedThreadsResponse as Response,
} from "@traycer/protocol/host/epic/archived-thread-preview";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { GUI_PROJECTS_EPIC_DOC_REPLICA } from "@/stores/epics/open-epic/projection-helpers";
import { compareNewestStarted } from "../chat-rows";

// The Host retains this many exact parents in a view, including empty pages.
const MAX_PARENTS = 64;
const SIZE = ARCHIVED_THREAD_PREVIEW_PAGE_ROWS;

export function previewParentKey(parent: Parent): string {
  return JSON.stringify([
    parent.chatId,
    parent.ownerUserId,
    parent.originHostId,
  ]);
}

export interface ThreadPreview {
  readonly rows: readonly Row[];
  readonly layout: { readonly threads: number; readonly action: boolean };
  readonly more: boolean;
  readonly retrying: boolean;
  readonly status: "loading" | "ready" | "retry";
  readonly read: () => void;
}

export type PreviewDemand = Parent | { readonly root: ArchivedBotPreviewRow };

export interface ThreadPreviewSurface {
  readonly bots: BotPreviewSurface | null;
  readonly subscribe: (listener: () => void) => () => void;
  /** Null suspends a pane. An empty range can be between visible anchors. */
  readonly setDemand: (parents: readonly PreviewDemand[] | null) => void;
  readonly getSnapshot: () => ReadonlyMap<string, ThreadPreview>;
}

interface Display {
  resuming: boolean;
  limit: number;
  waiting: boolean;
  failed: boolean;
}

interface Panel {
  visible: boolean;
  demand: Map<string, Parent>;
  readonly displayed: Map<string, Display>;
  publish: () => void;
}

interface Group {
  readonly parent: Parent;
  rows: readonly Row[] | null;
  next: string | null;
  readonly cursors: Set<string>;
  continuity: "current" | "shared" | "stale";
  retry: "offered" | "pending" | null;
}

type Pages = Extract<Response, { kind: "pages" }>;
type Page = Extract<Pages["groups"][number], { kind: "page" }>;

// A repeated first page without an invalidation certifies the existing
// prefix. It cannot replace the tail cursor or append another copy.
function confirmsPrefix(group: Group, page: Page): boolean {
  const rows = group.rows;
  return (
    rows !== null &&
    (rows.length > SIZE || group.next !== null) === (page.next !== null) &&
    JSON.stringify(rows.slice(0, SIZE)) === JSON.stringify(page.rows)
  );
}

function advancesPrefix(group: Group, page: Page): boolean {
  const last = group.rows?.at(-1);
  const first = page.rows.at(0);
  return (
    last !== undefined &&
    first !== undefined &&
    precedes(last, first) &&
    (page.next === null || !group.cursors.has(page.next))
  );
}

function displayStatus(
  group: Group,
  display: Display,
): ThreadPreview["status"] {
  if (group.retry === "offered") return "retry";
  if (needsFirst(group) || display.waiting) return "loading";
  if (display.failed) return "retry";
  return "ready";
}

function displayedPage(group: Group, display: Display) {
  // Keep an active pane's scroll geometry and depth during a sibling's
  // suspension. A returning pane waits for fresh evidence before drawing.
  const withheld = display.resuming && group.continuity === "stale";
  const rows = group.rows ?? [];
  const count = withheld ? 0 : Math.min(rows.length, display.limit);
  const more = !withheld && (count < rows.length || group.next !== null);
  return {
    rows,
    count,
    more,
    status: displayStatus(group, display),
    retrying: group.retry === "pending",
  };
}

// A viewport may contain only the middle of this preview. Dropping its
// height during revalidation would cancel the read that can restore it.
function previewLayout(
  previous: ThreadPreview | undefined,
  status: ThreadPreview["status"],
  count: number,
  more: boolean,
): ThreadPreview["layout"] {
  if (status === "loading" && count === 0 && previous?.layout.threads)
    return previous.layout;
  return { threads: count, action: more };
}

interface Flight {
  readonly request: Request;
  readonly keys: Set<string>;
  readonly controller: AbortController;
  readonly generation: number;
}

interface Source {
  readonly bots?: BotPreviewSource | undefined;
  readonly epicId: string;
  readonly viewerUserId: string;
  readonly servingHostId: string;
  readonly read: (request: Request, signal: AbortSignal) => Promise<unknown>;
  readonly current: (
    parent: Parent,
    rows: readonly Row[],
    archived: boolean,
  ) => boolean;
}

export interface ArchiveThreadSession {
  readonly createSurface: () => ThreadPreviewSurface;
  readonly reconcile: (changed: ReadonlySet<string>) => void;
  readonly clear: () => void;
  readonly restart: () => void;
}

function emptyGroup(parent: Parent): Group {
  return {
    parent,
    rows: null,
    next: null,
    cursors: new Set(),
    retry: null,
    continuity: "current",
  };
}

function needsFirst(group: Group): boolean {
  return group.rows === null || group.continuity === "stale";
}

function precedes(left: Row, right: Row): boolean {
  return (
    compareNewestStarted(
      { id: left.chatId, createdAt: left.createdAt },
      { id: right.chatId, createdAt: right.createdAt },
    ) < 0
  );
}

/** The view token belongs to the task. Only one call may advance it at a time.
 * A tab owns the amount revealed and whether it is waiting for another page. */
export function createArchiveThreadSession(
  source: Source,
): ArchiveThreadSession {
  const panels = new Set<Panel>();
  const groups = new Map<string, Group>();
  // The server may name a parent in a later invalidation even after a
  // point read withdrew its rendered rows.
  const known = new Map<string, Parent>();
  const demand = new Set<string>();
  const refilling = new Set<string>();
  let view: string | null = null;
  let generation = 0;
  let flight: Flight | null = null;
  let scheduled = false;
  let refused = false;
  // Both methods report winning chats. Their tokens are independent, so
  // check each incoming page against the other view before publishing.
  const threadOwners = new Map<string, string>();
  const bots = source.bots
    ? createArchiveBotSession(
        source.bots,
        source,
        retireChildren,
        conflictsWithThreads,
      )
    : null;

  function withholdConflict(key: string): void {
    if (flight?.keys.has(key)) cancel();
    invalidate(key);
    // Require an explicit retry from this parent. Two disagreeing peers
    // must not be able to trigger an endless series of mutual refills.
    fail(key);
  }

  function conflictsWithThreads(
    incoming: readonly ArchivedBotPreviewRow[],
  ): boolean {
    const conflicts = new Set<string>();
    for (const row of incoming) {
      const owner = threadOwners.get(row.chatId);
      if (owner !== undefined) conflicts.add(owner);
    }
    if (!conflicts.size) return false;
    for (const key of conflicts) withholdConflict(key);
    update();
    return true;
  }

  // Retire the dependent displays and outstanding reads before a root can
  // be replaced, even when the replacement has exactly the same address.
  function retireChildren(ids: ReadonlySet<string>): void {
    for (const panel of panels) {
      for (const [key, parent] of panel.demand)
        if (ids.has(parent.chatId)) panel.demand.delete(key);
    }
    for (const [key, group] of groups) {
      if (!ids.has(group.parent.chatId)) continue;
      if (flight?.keys.has(key)) cancel();
      demand.delete(key);
      refilling.delete(key);
      forget(key);
    }
    update();
  }

  function update(): void {
    for (const panel of panels) panel.publish();
    if (scheduled || flight !== null || demand.size === 0) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      pump();
    });
  }

  function cancel(): void {
    const old = flight;
    flight = null;
    generation++;
    old?.controller.abort();
  }

  function releaseThreads(key: string): void {
    for (const row of groups.get(key)?.rows ?? []) {
      if (threadOwners.get(row.chatId) === key) threadOwners.delete(row.chatId);
    }
  }

  function forget(key: string): void {
    releaseThreads(key);
    groups.delete(key);
    for (const panel of panels) panel.displayed.delete(key);
  }

  function resetView(): void {
    cancel();
    view = null;
    known.clear();
    for (const key of groups.keys()) forget(key);
    refilling.clear();
    demand.clear();
  }

  function restart(): void {
    bots?.invalidate();
    resetView();
    collect();
  }

  function clear(): void {
    bots?.clear();
    resetView();
    for (const panel of panels) panel.demand.clear();
    update();
  }

  function wanted(key: string): boolean {
    for (const panel of panels) {
      if (panel.displayed.get(key)?.waiting) return true;
    }
    return false;
  }

  function collectDemand(): void {
    const admitted = new Map<string, Parent>();
    for (const panel of panels) {
      for (const [key, parent] of panel.demand) {
        if (admitted.size === MAX_PARENTS) break;
        admitted.set(key, parent);
      }
    }
    for (const key of demand) {
      if (admitted.has(key)) continue;
      refilling.delete(key);
      flight?.keys.delete(key);
      const group = groups.get(key);
      if (group?.rows === null && group.retry !== "offered") forget(key);
    }
    demand.clear();
    for (const [key, parent] of admitted) {
      demand.add(key);
      const held = groups.get(key);
      // Keep the most recently visible groups last for eviction.
      groups.delete(key);
      groups.set(key, held ?? emptyGroup(parent));
    }
    for (const key of groups.keys()) {
      if (groups.size <= MAX_PARENTS) break;
      forget(key);
    }
  }

  function syncDisplays(): void {
    for (const panel of panels) {
      for (const [key, display] of panel.displayed) {
        if (!panel.demand.has(key) || !demand.has(key)) display.waiting = false;
        else if (groups.get(key)?.continuity === "stale")
          display.resuming = true;
      }
      for (const key of panel.demand.keys()) {
        if (demand.has(key) && !panel.displayed.has(key)) {
          panel.displayed.set(key, {
            resuming: groups.get(key)?.continuity === "stale",
            limit: SIZE,
            waiting: false,
            failed: false,
          });
        }
      }
    }
  }

  // Keep tracking a shared group after a pane suspends. The last active
  // reader can scroll away later, leaving no evidence for a returning pane.
  function suspend(panel: Panel): void {
    for (const [key, display] of panel.displayed) {
      display.resuming = true;
      const group = groups.get(key);
      if (group?.continuity === "current") group.continuity = "shared";
    }
  }

  function syncContinuity(): void {
    for (const [key, group] of groups) {
      if (group.continuity !== "shared") continue;
      if (!demand.has(key)) {
        group.continuity = "stale";
        continue;
      }
      let resumed = false;
      let suspended = false;
      for (const panel of panels) {
        const display = panel.displayed.get(key);
        if (!display?.resuming) continue;
        if (panel.demand.has(key)) {
          display.resuming = false;
          resumed = true;
        } else suspended = true;
      }
      if (resumed && !suspended) group.continuity = "current";
    }
  }

  function collect(): void {
    if (![...panels].some((panel) => panel.visible)) {
      clear();
      return;
    }
    collectDemand();
    syncContinuity();
    syncDisplays();
    if (
      flight &&
      (flight.keys.size === 0 ||
        (flight.request.kind === "continue" &&
          !wanted(previewParentKey(flight.request.parent))))
    )
      cancel();
    update();
  }

  function press(panel: Panel, key: string, display: Display): void {
    const group = groups.get(key);
    if (
      !group ||
      !demand.has(key) ||
      !panel.demand.has(key) ||
      panel.displayed.get(key) !== display ||
      display.waiting
    )
      return;
    refilling.delete(key);
    display.failed = false;
    if (group.rows === null || group.continuity === "stale")
      group.retry = "pending";
    else if (display.limit < group.rows.length) display.limit += SIZE;
    else if (group.next !== null) display.waiting = true;
    update();
  }

  function createSurface(): ThreadPreviewSurface {
    const roots = bots?.createSurface() ?? null;
    let notify: (() => void) | null = null;
    let snapshot = new Map<string, ThreadPreview>();
    const panel: Panel = {
      visible: false,
      demand: new Map(),
      displayed: new Map(),
      publish() {
        const next = new Map<string, ThreadPreview>();
        let changed = false;
        for (const [key, display] of panel.displayed) {
          const group = groups.get(key);
          if (!group) continue;
          const { rows, count, more, status, retrying } = displayedPage(
            group,
            display,
          );
          const old = snapshot.get(key);
          if (
            old &&
            old.more === more &&
            old.status === status &&
            old.retrying === retrying &&
            old.rows.length === count &&
            old.rows[0] === (count === 0 ? undefined : rows[0])
          ) {
            next.set(key, old);
            continue;
          }
          changed = true;
          const limit = display.limit;
          next.set(key, {
            rows: rows.slice(0, count),
            layout: previewLayout(old, status, count, more),
            more,
            retrying,
            status,
            read: () => {
              if (display.limit === limit) press(panel, key, display);
            },
          });
        }
        if (!changed && next.size === snapshot.size) return;
        snapshot = next;
        notify?.();
      },
    };
    return {
      bots: roots,
      getSnapshot: () => snapshot,
      subscribe(listener) {
        notify = listener;
        panels.add(panel);
        roots?.setVisible(panel.visible);
        collect();
        return () => {
          notify = null;
          suspend(panel);
          panels.delete(panel);
          roots?.setVisible(false);
          panel.displayed.clear();
          snapshot = new Map();
          if (panels.size === 0) {
            refused = false;
            clear();
          } else collect();
        };
      },
      setDemand(parents) {
        roots?.setVisible(parents !== null);
        if (refused) {
          panel.visible = parents !== null;
          return;
        }
        const next = new Map<string, Parent>();
        for (const item of parents ?? []) {
          if ("root" in item) {
            const { root } = item;
            if (!root.archivedThreadCount || bots?.get(root.chatId) !== root)
              continue;
            const { chatId, ownerUserId, originHostId } = root;
            next.set(previewParentKey(root), {
              chatId,
              ownerUserId,
              originHostId,
            });
          } else if (!bots?.get(item.chatId))
            next.set(previewParentKey(item), item);
        }
        if (
          panel.visible === (parents !== null) &&
          next.size === panel.demand.size &&
          [...next.keys()].every((key) => panel.demand.has(key))
        )
          return;
        if (parents === null) suspend(panel);
        panel.visible = parents !== null;
        panel.demand = next;
        if (notify) collect();
      },
    };
  }

  function pump(): void {
    if (flight !== null) return;
    const first: Parent[] = [];
    const scope = {
      epicId: source.epicId,
      hasDocReplica: GUI_PROJECTS_EPIC_DOC_REPLICA,
    };
    for (const key of demand) {
      const group = groups.get(key);
      if (!group || group.retry === "offered") continue;
      if (needsFirst(group)) {
        if (first.length < ARCHIVED_THREAD_PREVIEW_MAX_GROUPS)
          first.push(group.parent);
        continue;
      }
      if (view !== null && group.next !== null && wanted(key)) {
        start(
          {
            ...scope,
            kind: "continue",
            view,
            parent: group.parent,
            cursor: group.next,
          },
          [key],
        );
        return;
      }
    }
    if (first.length)
      start(
        { ...scope, kind: "first", view, parents: first },
        first.map(previewParentKey),
      );
  }

  function start(request: Request, keys: string[]): void {
    const parents =
      request.kind === "first" ? request.parents : [request.parent];
    if (
      parents.some(
        (parent) =>
          !source.current(parent, [], Boolean(bots?.get(parent.chatId))),
      )
    ) {
      for (const key of keys) fail(key);
      update();
      return;
    }
    const call = {
      request,
      keys: new Set(keys),
      controller: new AbortController(),
      generation: ++generation,
    };
    flight = call;
    void send(call);
  }

  async function send(call: Flight): Promise<void> {
    let answer: unknown;
    try {
      answer = await source.read(call.request, call.controller.signal);
    } catch (error) {
      if (flight !== call) return;
      if (lastingHostRefusal(error) !== null) {
        refused = true;
        clear();
        return;
      }
    }
    if (flight !== call) return;
    flight = null;
    const parents = [...groups.values()];
    const reply = previewArchivedThreadsAnswerForRequest(call.request, answer, {
      ...source,
      currentView: view,
      requestGeneration: call.generation,
      currentGeneration: generation,
      knownParents: [
        ...known.values(),
        ...parents.map((group) => group.parent),
      ],
      certifiedParents: new Map(
        parents
          .filter((group) => group.rows !== null)
          .map(({ parent }) => [parent.chatId, parent]),
      ),
    });
    if (reply?.kind !== "pages" || !accepts(reply, call.keys)) {
      for (const key of call.keys) fail(key);
    } else {
      apply(reply, call.keys);
    }
    update();
  }

  function fail(key: string): void {
    const group = groups.get(key);
    if (group && needsFirst(group)) group.retry = "offered";
    for (const panel of panels) {
      const display = panel.displayed.get(key);
      if (display?.waiting) {
        display.waiting = false;
        display.failed = true;
      }
    }
  }

  function retainedMembership(reply: Pages) {
    const invalidated = new Set(
      reply.transition.kind === "delta"
        ? reply.transition.invalidatedParents.map(previewParentKey)
        : [],
    );
    const parents = new Set<string>();
    if (reply.transition.kind !== "reset") {
      for (const [key, group] of groups) {
        if (invalidated.has(key) || group.rows === null) continue;
        parents.add(key);
      }
    }
    return parents;
  }

  function accepts(reply: Pages, requested: ReadonlySet<string>): boolean {
    const parents = retainedMembership(reply);
    const heldThread = (id: string): boolean => {
      const owner = threadOwners.get(id);
      return owner !== undefined && parents.has(owner);
    };
    for (const result of reply.groups) {
      if (result.kind !== "page") continue;
      const key = previewParentKey(result.parent);
      if (!requested.has(key)) continue;
      const group = groups.get(key);
      if (!group || heldThread(result.parent.chatId)) return false;
      // A held first page is compared at installation, independently of
      // other groups. None of its incoming rows will be appended.
      if (result.after === null && parents.has(key)) continue;
      if (result.after !== null && !advancesPrefix(group, result)) return false;
      for (const row of result.rows) {
        if (heldThread(row.chatId)) return false;
      }
    }
    return true;
  }

  function invalidate(key: string): void {
    const group = groups.get(key);
    if (!group) return;
    if (!demand.has(key)) {
      forget(key);
      return;
    }
    releaseThreads(key);
    const replacement = emptyGroup(group.parent);
    if (refilling.has(key)) replacement.retry = "offered";
    refilling.add(key);
    groups.set(key, replacement);
    for (const panel of panels) {
      const display = panel.displayed.get(key);
      if (!display) continue;
      display.limit = SIZE;
      display.waiting = false;
      display.failed = false;
    }
  }

  function rootConflicts(
    reply: Pages,
    requested: ReadonlySet<string>,
  ): ReadonlySet<string> {
    const conflicts = new Set<string>();
    if (!bots) return conflicts;
    // Every group must see the same root receipt, even if an earlier
    // group in this batch would invalidate it.
    for (const result of reply.groups) {
      if (result.kind !== "page") continue;
      const key = previewParentKey(result.parent);
      if (requested.has(key) && result.rows.some((row) => bots.get(row.chatId)))
        conflicts.add(key);
    }
    return conflicts;
  }

  function retireInvalidGroups(reply: Pages): void {
    const { transition } = reply;
    const invalid = new Set<string>();
    if (transition.kind === "reset") {
      for (const key of groups.keys()) invalid.add(key);
    } else if (transition.kind === "delta") {
      for (const parent of transition.invalidatedParents)
        invalid.add(previewParentKey(parent));
    }
    for (const result of reply.groups) {
      if (result.kind === "expired")
        invalid.add(previewParentKey(result.parent));
    }
    if (transition.kind === "reset") known.clear();
    for (const key of invalid) {
      known.delete(key);
      invalidate(key);
    }
    if (
      bots &&
      (transition.kind === "reset" ||
        (transition.kind === "delta" &&
          transition.invalidatedParents.some((parent) =>
            bots.get(parent.chatId),
          )) ||
        reply.groups.some(
          (result) =>
            result.kind === "expired" && bots.get(result.parent.chatId),
        ))
    )
      bots.invalidate();
  }

  function installPage(key: string, group: Group, result: Page): void {
    const confirming = result.after === null && group.rows !== null;
    if (confirming && !confirmsPrefix(group, result)) {
      // The receipt didn't announce this change. Retire the entire prefix
      // and require one fresh first read before publishing any of it.
      invalidate(key);
      return;
    }
    let prefix = group.rows ?? result.rows;
    if (result.after !== null) prefix = [...prefix, ...result.rows];
    const root = bots?.get(result.parent.chatId);
    // A stable first page confirms the existing suffix, whose cursor may
    // already be at EOF even though the first page has a continuation.
    const tail = confirming ? group.next : result.next;
    if (
      root &&
      (previewParentKey(root) !== key ||
        (tail === null
          ? prefix.length !== root.archivedThreadCount
          : prefix.length >= root.archivedThreadCount))
    ) {
      bots?.invalidate();
      return;
    }
    if (!source.current(result.parent, prefix, root !== undefined)) {
      invalidate(key);
      fail(key);
      return;
    }
    group.retry = null;
    refilling.delete(key);
    group.rows = prefix;
    finishPage(key, group, confirming ? null : result);
  }

  function finishPage(key: string, group: Group, added: Page | null): void {
    if (added !== null) {
      for (const row of added.rows) threadOwners.set(row.chatId, key);
      group.next = added.next;
      if (added.next !== null) group.cursors.add(added.next);
    }
    group.continuity = "current";
    for (const panel of panels) {
      const display = panel.displayed.get(key);
      if (!display) continue;
      if (panel.demand.has(key)) display.resuming = false;
      if (display.resuming) group.continuity = "shared";
      if (display.waiting) {
        display.limit += SIZE;
        display.waiting = false;
      }
    }
  }

  function apply(reply: Pages, requested: ReadonlySet<string>): void {
    // A chat retired as a root by this transition may now be a thread.
    retireInvalidGroups(reply);
    const conflicts = rootConflicts(reply, requested);
    for (const key of conflicts) withholdConflict(key);
    if (conflicts.size > 0) bots?.invalidate();
    view = reply.view;
    for (const result of reply.groups) {
      const key = previewParentKey(result.parent);
      if (result.kind === "page") known.set(key, result.parent);
      if (!requested.has(key) || conflicts.has(key)) continue;
      const group = groups.get(key);
      if (!group || result.kind === "expired") continue;
      if (result.kind === "incomplete") {
        fail(key);
        continue;
      }
      installPage(key, group, result);
    }
    // Never keep a receipt after losing identities needed to validate it.
    if (known.size > MAX_PARENTS) {
      resetView();
      collect();
    }
  }

  function reconcile(changed: ReadonlySet<string>): void {
    bots?.reconcile(changed);
    const stale: string[] = [];
    for (const [key, group] of groups) {
      if (
        changed.has(group.parent.chatId) ||
        (changed.size > 0 &&
          group.rows?.some((row) => changed.has(row.chatId))) ||
        !source.current(
          group.parent,
          group.rows ?? [],
          Boolean(bots?.get(group.parent.chatId)),
        )
      )
        stale.push(key);
    }
    if (!stale.length) return;
    if (
      bots &&
      stale.some((key) => {
        const group = groups.get(key);
        return group && bots.get(group.parent.chatId);
      })
    )
      bots.invalidate();
    if (stale.some((key) => flight?.keys.has(key))) cancel();
    for (const key of stale) invalidate(key);
    update();
  }

  return { createSurface, reconcile, clear, restart };
}
