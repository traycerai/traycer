import {
  ARCHIVED_BOT_PREVIEW_PAGE_ROWS,
  previewArchivedBotsAnswerForRequest,
  type ArchivedBotPreviewAuthority,
  type ArchivedBotPreviewRow as Bot,
  type PreviewArchivedBotsRequest as Request,
  type PreviewArchivedBotsResponse,
} from "@traycer/protocol/host/epic/archived-bot-preview";
import { lastingHostRefusal } from "@/lib/host/lasting-host-refusal";
import { GUI_PROJECTS_EPIC_DOC_REPLICA } from "@/stores/epics/open-epic/projection-helpers";

const SIZE = ARCHIVED_BOT_PREVIEW_PAGE_ROWS;
type Page = Extract<PreviewArchivedBotsResponse, { kind: "page" }>;

export interface BotPreviewSource {
  readonly read: (request: Request, signal: AbortSignal) => Promise<unknown>;
  readonly current: (rows: readonly Bot[]) => boolean;
}

export interface BotPreview {
  readonly rows: readonly Bot[];
  readonly expanded: ReadonlySet<Bot>;
  readonly toggle: (bot: Bot) => void;
  readonly status: "loading" | "ready" | "retry";
  readonly loadMore: (() => void) | null;
  readonly retry: (() => void) | null;
}

export interface BotPreviewSurface {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => BotPreview;
  readonly setVisible: (visible: boolean) => void;
}

const EMPTY: BotPreview = {
  rows: [],
  expanded: new Set(),
  toggle: () => {},
  status: "loading",
  loadMore: null,
  retry: null,
};

interface Pane {
  expanded: ReadonlySet<Bot>;
  limit: number;
  confirm: boolean;
  waiting: boolean;
  failed: boolean;
  publish: () => void;
}

interface Flight {
  readonly request: Request;
  readonly controller: AbortController;
  readonly generation: number;
}

type Scope = Pick<
  ArchivedBotPreviewAuthority,
  "epicId" | "viewerUserId" | "servingHostId"
>;

// Only this session can certify an archived parent. The thread view can
// outlive a root reset, but children of the retired roots cannot.
export function createArchiveBotSession(
  source: BotPreviewSource,
  scope: Scope,
  retireChildren: (ids: ReadonlySet<string>) => void,
  conflictsWithThreads: (incoming: readonly Bot[]) => boolean,
) {
  const panes = new Set<Pane>();
  const heldChatIds = new Set<string>();
  const byId = new Map<string, Bot>();
  const cursors = new Set<string>();
  const rows: Bot[] = [];
  let firstPage: ArchivedBotPreviewAuthority["firstPage"] = null;
  let view: string | null = null;
  let next: string | null = null;
  let generation = 0;
  let flight: Flight | null = null;
  let scheduled = false;
  let refused = false;

  function cancel(): void {
    const old = flight;
    flight = null;
    generation++;
    old?.controller.abort();
  }

  function retire(): void {
    cancel();
    if (heldChatIds.size) retireChildren(heldChatIds);
    view = null;
    firstPage = null;
    next = null;
    rows.length = 0;
    byId.clear();
    heldChatIds.clear();
    cursors.clear();
    for (const pane of panes) {
      pane.expanded = EMPTY.expanded;
      pane.limit = SIZE;
      pane.waiting = false;
      pane.failed = false;
      pane.confirm = false;
    }
  }

  function wants(pane: Pane, kind: Request["kind"]): boolean {
    if (pane.failed) return false;
    return kind === "first" ? view === null || pane.confirm : pane.waiting;
  }

  function update(): void {
    for (const pane of panes) pane.publish();
    if (flight || scheduled || refused || !panes.size) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (flight || refused || !source.current([])) return;
      const task = {
        epicId: scope.epicId,
        hasDocReplica: GUI_PROJECTS_EPIC_DOC_REPLICA,
      };
      const visible = [...panes];
      if (visible.some((pane) => wants(pane, "first")))
        start({ ...task, kind: "first", view });
      else if (view && next && visible.some((pane) => wants(pane, "continue")))
        start({ ...task, kind: "continue", view, cursor: next });
    });
  }

  function invalidate(): void {
    retire();
    update();
  }

  function start(request: Request): void {
    const call = {
      request,
      controller: new AbortController(),
      generation: ++generation,
    };
    flight = call;
    void send(call);
  }

  function fail(kind: Request["kind"]): void {
    for (const pane of panes) {
      if (wants(pane, kind)) pane.failed = true;
    }
    update();
  }

  async function send(call: Flight): Promise<void> {
    const { request, controller } = call;
    let answer: unknown;
    try {
      answer = await source.read(request, controller.signal);
    } catch (error) {
      if (flight !== call) return;
      if (lastingHostRefusal(error) !== null) {
        refused = true;
        invalidate();
        return;
      }
    }
    if (flight !== call) return;
    flight = null;
    const reply = previewArchivedBotsAnswerForRequest(request, answer, {
      ...scope,
      hasDocReplica: GUI_PROJECTS_EPIC_DOC_REPLICA,
      currentGeneration: generation,
      requestGeneration: call.generation,
      currentView: view,
      currentCursor: next,
      firstPage,
      lastRow: rows.at(-1) ?? null,
      heldChatIds,
    });
    if (!source.current([])) {
      clear();
      return;
    }
    if (reply?.kind === "expired") {
      invalidate();
      return;
    }
    if (!reply || reply.kind === "unavailable") {
      fail(request.kind);
      return;
    }
    installPage(request.kind, reply);
  }

  function installPage(kind: Request["kind"], reply: Page): void {
    if (reply.transition === "reset") retire();
    if (
      !source.current(reply.rows) ||
      (reply.after !== null && reply.next !== null && cursors.has(reply.next))
    ) {
      fail(kind);
      return;
    }
    if (conflictsWithThreads(reply.rows)) {
      invalidate();
      return;
    }
    // A stable first response certifies the suffix and EOF too. Keep the
    // actual continuation cursor, all row identities and each pane's depth.
    if (reply.after !== null || reply.transition !== "stable") {
      view = reply.view;
      next = reply.next;
      if (next) cursors.add(next);
      if (reply.after === null) firstPage = { rows: reply.rows, next };
      for (const row of reply.rows) {
        rows.push(row);
        heldChatIds.add(row.chatId);
        byId.set(row.chatId, row);
      }
    }
    settlePanes(kind);
  }

  function settlePanes(kind: Request["kind"]): void {
    for (const pane of panes) {
      if (kind === "first") {
        if (pane.confirm || !pane.waiting) pane.failed = false;
        pane.confirm = false;
      } else if (pane.waiting) {
        pane.limit += SIZE;
        pane.waiting = false;
        pane.failed = false;
      }
    }
    update();
  }

  function clear(): void {
    retire();
    for (const pane of panes) pane.publish();
  }

  function paneWindow(pane: Pane) {
    const hidden = !panes.has(pane) || pane.confirm || !view;
    const count = hidden ? 0 : Math.min(rows.length, pane.limit);
    let status: BotPreview["status"] = "ready";
    if (pane.failed) status = "retry";
    else if (hidden || pane.waiting) status = "loading";
    const more = status === "ready" && (count < rows.length || next !== null);
    return { count, status, more };
  }

  function createSurface(): BotPreviewSurface {
    let notify: (() => void) | null = null;
    let snapshot = EMPTY;
    let visible = false;
    let previous: ArchivedBotPreviewAuthority["firstPage"] = null;
    function toggle(bot: Bot): void {
      if (
        !panes.has(pane) ||
        byId.get(bot.chatId) !== bot ||
        !bot.archivedThreadCount
      )
        return;
      const expanded = new Set(pane.expanded);
      if (!expanded.delete(bot)) expanded.add(bot);
      pane.expanded = expanded;
      pane.publish();
    }
    const pane: Pane = {
      expanded: EMPTY.expanded,
      limit: SIZE,
      confirm: false,
      waiting: false,
      failed: false,
      publish() {
        const { count, status, more } = paneWindow(pane);
        const unchanged =
          snapshot.rows.length === count &&
          (count === 0 || snapshot.rows[0] === rows[0]);
        if (
          unchanged &&
          snapshot.expanded === pane.expanded &&
          status === snapshot.status &&
          more === (snapshot.loadMore !== null)
        )
          return;
        const current: BotPreview = {
          expanded: pane.expanded,
          toggle,
          rows: unchanged ? snapshot.rows : rows.slice(0, count),
          status,
          loadMore: more
            ? () => {
                if (snapshot !== current || !panes.has(pane)) return;
                if (count < rows.length) pane.limit += SIZE;
                else pane.waiting = true;
                update();
              }
            : null,
          retry: pane.failed
            ? () => {
                if (snapshot !== current || !panes.has(pane)) return;
                pane.failed = false;
                update();
              }
            : null,
        };
        snapshot = current;
        notify?.();
      },
    };

    function sync(): void {
      if (visible && notify) {
        if (panes.has(pane)) return;
        // Search can replace the list entirely. A new surface joining a
        // retained view has no continuity evidence of its own, even at EOF.
        pane.confirm = firstPage !== null;
        if (previous === null || previous !== firstPage) {
          pane.limit = SIZE;
          pane.expanded = EMPTY.expanded;
        }
        panes.add(pane);
      } else {
        if (!panes.delete(pane)) return;
        previous = firstPage;
        pane.waiting = false;
        pane.failed = false;
        pane.confirm = false;
        pane.publish();
        if (!panes.size) {
          previous = null;
          pane.expanded = EMPTY.expanded;
          refused = false;
          retire();
        } else {
          const kind = flight?.request.kind;
          if (kind && ![...panes].some((other) => wants(other, kind))) cancel();
        }
      }
      update();
    }
    return {
      getSnapshot: () => snapshot,
      subscribe(listener) {
        notify = listener;
        sync();
        return () => {
          notify = null;
          sync();
        };
      },
      setVisible(value) {
        visible = value;
        sync();
      },
    };
  }

  return {
    createSurface,
    clear,
    invalidate,
    get: (id: string) => byId.get(id),
    reconcile(changed: ReadonlySet<string>) {
      // A membership frame can add an unseen root or invalidate a
      // previously empty result. Ordinary head updates carry no changed IDs.
      if (changed.size > 0 || !source.current(rows)) invalidate();
    },
  };
}
