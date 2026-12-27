import { useMemo, useSyncExternalStore } from "react";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import {
  browserSessionsCoordinatorEntries,
  subscribeToBrowserSessionsCoordinators,
} from "@/lib/browser-view/sessions/browser-sessions-coordinator";

/** One task's live browser inventory, before task titles are attached. */
interface WarmBrowserEpic {
  readonly epicId: string;
  readonly sessions: ReadonlyArray<BrowserSessionInfo>;
}

const EMPTY_BROWSER_EPICS: ReadonlyArray<WarmBrowserEpic> = [];

/**
 * Every browser tab this window can see, grouped by the task it belongs to.
 * ## Why sessions are unioned per epic
 *
 * One epic can have a coordinator per HOST - a task worked from two machines
 * with a browser surface open on each - and each answers only for its own.
 */
export function useBrowserSessionsPlane(): ReadonlyArray<WarmBrowserEpic> {
  const source = useMemo(() => createBrowserSessionsPlaneSource(), []);
  return useSyncExternalStore(
    source.subscribe,
    source.read,
    () => EMPTY_BROWSER_EPICS,
  );
}

interface BrowserSessionsPlaneSource {
  readonly subscribe: (listener: () => void) => () => void;
  /** Returns the SAME array until its content key changes. */
  readonly read: () => ReadonlyArray<WarmBrowserEpic>;
}

function createBrowserSessionsPlaneSource(): BrowserSessionsPlaneSource {
  let published = EMPTY_BROWSER_EPICS;
  let publishedKey = "";
  return {
    subscribe: (listener) => subscribeToBrowserSessionsCoordinators(listener),
    read: () => {
      const next = readBrowserEpics();
      const key = browserEpicsContentKey(next);
      if (key === publishedKey) return published;
      publishedKey = key;
      published = next;
      return next;
    },
  };
}

function readBrowserEpics(): ReadonlyArray<WarmBrowserEpic> {
  const sessionsByEpicId = new Map<string, BrowserSessionInfo[]>();
  for (const entry of browserSessionsCoordinatorEntries()) {
    // A coordinator that has not delivered its first full snapshot is reporting
    // its PREVIOUS incarnation's items, so its tabs are not yet a claim about
    // this connection. Listing them would let a reconnect briefly show pages
    // that may already be gone.
    if (!entry.state.inventoryReady) continue;
    if (entry.state.items.length === 0) continue;
    const existing = sessionsByEpicId.get(entry.epicId);
    if (existing === undefined) {
      sessionsByEpicId.set(entry.epicId, [...entry.state.items]);
    } else {
      existing.push(...entry.state.items);
    }
  }
  if (sessionsByEpicId.size === 0) return EMPTY_BROWSER_EPICS;
  return Array.from(sessionsByEpicId.entries()).map(([epicId, sessions]) => ({
    epicId,
    sessions,
  }));
}

/**
 * Everything a row is built FROM, and nothing else.
 *
 * `lastActivityAt` and `runtime.revision` move on essentially every frame and
 * change no row on this page, so they are deliberately absent: including them
 * would make the content key change as fast as the object identity it exists to
 * replace. The driving chat ids are in, because the row names the conversation
 * driving the tab.
 */
function browserEpicsContentKey(epics: ReadonlyArray<WarmBrowserEpic>): string {
  return epics
    .map((epic) =>
      [
        epic.epicId,
        ...epic.sessions.map((session) =>
          [
            session.hostId,
            session.sessionId,
            ...session.tabs.map((tab) =>
              [
                tab.tabId,
                tab.title ?? "",
                tab.url,
                tab.status,
                tab.drivenBy.map((driver) => driver.chatId).join(","),
              ].join("|"),
            ),
          ].join("\u001e"),
        ),
      ].join("\u001f"),
    )
    .join("\u001d");
}
