import {
  sameChatIdentity,
  tileChatIdentity,
} from "@/components/task-bots/chat-authority";
import { create } from "zustand";
import type { EpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  makeSelectPanelFrontTile,
  type PanelTileSource,
} from "./panel-front-tile";

export const WORKER_STEP = 50;
export interface WorkerPage {
  readonly open: boolean;
  readonly limit: number;
  readonly extra: string | null;
}
export type WorkerPages = ReadonlyMap<string, WorkerPage>;

export interface WorkerStart {
  readonly id: string;
  readonly botId: string;
  readonly initial: boolean;
}

interface PanelPages {
  readonly byBot: ReadonlyMap<string, WorkerPages>;
  readonly open: number;
  readonly bonus?: { botId: string; source: PanelTileSource } | undefined;
}

const empty: PanelPages = { byBot: new Map(), open: 0 };
const panels = create<ReadonlyMap<string, PanelPages>>(() => new Map());

export function __resetWorkerPagesForTests() {
  panels.setState(panels.getInitialState(), true);
}

export function useWorkerPages(tabId: string) {
  return panels((state) => state.get(tabId) ?? empty);
}

/** A thread and a worker always start closed. Only a bot's starting value can change with the next list. */
export function rememberBotPages(
  tabId: string,
  rows: Iterable<{ readonly fold?: WorkerStart | undefined }>,
) {
  panels.setState((state) => {
    const panel = state.get(tabId) ?? empty;
    let byBot: Map<string, WorkerPages> | undefined;
    let open = panel.open;
    for (const { fold } of rows) {
      if (
        !fold ||
        fold.botId !== fold.id ||
        panel.byBot.get(fold.id)?.has(fold.id)
      )
        continue;
      byBot ??= new Map(panel.byBot);
      byBot.set(
        fold.id,
        new Map(panel.byBot.get(fold.id)).set(fold.id, {
          open: fold.initial,
          limit: WORKER_STEP,
          extra: null,
        }),
      );
      if (fold.initial) open++;
    }
    return byBot ? new Map(state).set(tabId, { ...panel, byBot, open }) : state;
  }, true);
}

export function setWorkerPage(
  { tabId, source }: { tabId: string; source: PanelTileSource },
  botId: string,
  id: string,
  page: WorkerPage,
) {
  panels.setState((state) => {
    const panel = state.get(tabId) ?? empty;
    const pages = new Map(panel.byBot.get(botId));
    const before = pages.get(id);
    pages.set(id, page);
    const open = panel.open + Number(page.open) - Number(before?.open === true);
    return new Map(state).set(tabId, {
      byBot: new Map(panel.byBot).set(botId, pages),
      bonus: page.extra === null ? panel.bonus : { botId, source },
      open,
    });
  }, true);
}

export function collapseWorkers(tabId: string) {
  panels.setState((state) => {
    const panel = state.get(tabId);
    if (!panel?.open) return state;
    const byBot = new Map<string, WorkerPages>();
    for (const [bot, pages] of panel.byBot) {
      byBot.set(
        bot,
        new Map(
          [...pages.keys()].map((id) => [
            id,
            { open: false, limit: WORKER_STEP, extra: null },
          ]),
        ),
      );
    }
    return new Map(state).set(tabId, { byBot, open: 0 });
  }, true);
}

/** A page can have an extra place only along the one path held in this tab. */
export function releaseWorkerExtras(
  tabId: string,
  held: ReadonlyMap<string, { readonly chat: { readonly id: string } }> | null,
  source: PanelTileSource,
) {
  const state = panels.getState();
  const panel = state.get(tabId);
  if (!panel?.bonus) return;
  const bot = panel.bonus.botId;
  const pages = panel.byBot.get(bot);
  if (!pages) return;
  let next: Map<string, WorkerPage> | undefined;
  let remaining = false;
  for (const [id, page] of pages) {
    if (page.extra === null) continue;
    if (held?.get(id)?.chat.id === page.extra) {
      remaining = true;
      continue;
    }
    next ??= new Map(pages);
    next.set(id, { ...page, extra: null });
  }
  if (!next && remaining && panel.bonus.source === source) return;
  panels.setState(
    new Map(state).set(tabId, {
      ...panel,
      bonus: remaining ? { botId: bot, source } : undefined,
      byBot: next ? new Map(panel.byBot).set(bot, next) : panel.byBot,
    }),
    true,
  );
}

function retired(
  tabId: string,
  state: EpicCanvasStore,
  before: EpicCanvasStore,
) {
  return (
    (state.openTabOrder !== before.openTabOrder &&
      before.openTabOrder.includes(tabId) &&
      !state.openTabOrder.includes(tabId)) ||
    (before.tabsById[tabId] !== undefined &&
      state.tabsById[tabId] === undefined)
  );
}

// A chat and its file diff hold the same worker even while search unmounts the list.
function heldTileChanged(
  tabId: string,
  source: PanelTileSource,
  state: EpicCanvasStore,
  before: EpicCanvasStore,
): boolean {
  if (
    state.canvasByTabId[tabId] === before.canvasByTabId[tabId] &&
    (source !== "secondary" ||
      state.mobileSecondaryTileByTabId[tabId] ===
        before.mobileSecondaryTileByTabId[tabId])
  )
    return false;
  const select = makeSelectPanelFrontTile(tabId, source);
  const from = select(before);
  const to = select(state);
  if (from === to) return false;
  const previous = from && tileChatIdentity(from);
  const current = to && tileChatIdentity(to);
  return !previous || !current || !sameChatIdentity(previous, current);
}

/** The list can be unmounted during search, or mounted twice for one tab. */
export function syncWorkerPages(
  state: EpicCanvasStore,
  before: EpicCanvasStore,
) {
  const pages = panels.getState();
  if (!pages.size) return;
  const tabsChanged = state.openTabOrder !== before.openTabOrder;
  const recordsChanged = state.tabsById !== before.tabsById;
  if (
    !tabsChanged &&
    !recordsChanged &&
    state.canvasByTabId === before.canvasByTabId &&
    state.mobileSecondaryTileByTabId === before.mobileSecondaryTileByTabId
  )
    return;
  for (const [tabId, panel] of pages) {
    if (retired(tabId, state, before)) {
      const next = new Map(panels.getState());
      next.delete(tabId);
      panels.setState(next, true);
    } else if (
      panel.bonus &&
      heldTileChanged(tabId, panel.bonus.source, state, before)
    ) {
      releaseWorkerExtras(tabId, null, panel.bonus.source);
    }
  }
}
