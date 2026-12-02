/** A page's contents as the menu reads them for a key: Electron's `WebContents`. */
interface MenuKeyPage {
  isDestroyed(): boolean;
  setIgnoreMenuShortcuts(ignore: boolean): void;
}

/** By window, the agents' keys sent into it that Chromium may not have answered yet. */
const agentKeysGoing = new Map<string, number>();

/**
 * A key-down going to `page`, a page of window `windowId`: the person's own,
 * or one a DevTools client (an agent) sent. Electron hands a key the page
 * leaves unconsumed to the window's menu unless the page ignores menu
 * shortcuts as it comes back, so this sets that for it: the menu acts on the
 * person's key, and on none while an agent's key into the window may still
 * come back, since the page reads only the last key's setting.
 */
export function notePageKey(
  page: MenuKeyPage,
  windowId: string,
  byPerson: boolean,
): void {
  if (page.isDestroyed()) return;
  page.setIgnoreMenuShortcuts(!byPerson || agentKeysGoing.has(windowId));
}

/**
 * Sends an agent's key into window `windowId`. Chromium answers it in the
 * task it hands the key, if the page left it, to the menu, so the key counts
 * as going until a task after the answer.
 */
export async function sendAgentKey<Result>(
  windowId: string,
  send: () => Promise<Result>,
): Promise<Result> {
  agentKeysGoing.set(windowId, (agentKeysGoing.get(windowId) ?? 0) + 1);
  try {
    return await send();
  } finally {
    setImmediate(() => {
      const left = (agentKeysGoing.get(windowId) ?? 0) - 1;
      if (left > 0) agentKeysGoing.set(windowId, left);
      else agentKeysGoing.delete(windowId);
    });
  }
}
