import { create } from "zustand";
import {
  WORKER_STEP,
  type WorkerFold,
  type WorkerPage,
  type WorkerPages,
} from "./worker-outline";

interface PanelPages {
  readonly byBot: ReadonlyMap<string, WorkerPages>;
  readonly open: number;
}

const empty: PanelPages = { byBot: new Map(), open: 0 };
const panels = create<ReadonlyMap<string, PanelPages>>(() => new Map());

export function useWorkerPages(tabId: string) {
  return panels((state) => state.get(tabId) ?? empty);
}

/** A thread and a worker always start closed. Only a bot's starting value can change with the next list. */
export function rememberBotPages(
  tabId: string,
  rows: Iterable<{ readonly fold?: WorkerFold | undefined }>,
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
    return byBot ? new Map(state).set(tabId, { byBot, open }) : state;
  }, true);
}

export function setWorkerPage(
  tabId: string,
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
