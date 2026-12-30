import { use, useCallback } from "react";
import {
  CONNECTOR_GUEST_REFUSAL,
  refuseGuestTransport,
} from "@traycer/protocol/host/browser/connector-guest-policy";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { toast } from "sonner";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { browserSessionsRefusal } from "@traycer-clients/shared/platform/browser-view";
import {
  useMaybeBrowserOpenSessionsSnapshot,
  useMaybeBrowserSessionsSnapshot,
  type BrowserSessionsSnapshot,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { electronTabBinding } from "@/lib/browser-view/sessions/electron-tab-directory";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { parseHttpUrl } from "@/lib/browser-view/browser-tab-display";
import { loopbackAddressOf } from "@/lib/browser-view/open-on-phone/loopback-page";
import {
  openBrowserTabFromSessions,
  preparePendingBrowserTile,
} from "@/lib/browser-view/tiles/pending-browser-tab";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { useOpenExternalLink } from "@/lib/links/open-external-link";
import {
  hashOf,
  isSecurityUpgrade,
  samePageKey,
} from "@/lib/links/normalize-url";
import type {
  TileOpenIntent,
  TileOpenModifiers,
  TileOpenTarget,
} from "@/lib/canvas/tile-open/intent";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type {
  BrowserSessionTileRef,
  PendingBrowserSessionTileRef,
} from "@/stores/epics/canvas/types";
import {
  tilePlacementForCategory,
  useSettingsStore,
} from "@/stores/settings/settings-store";

export interface OpenBrowserUrlInput {
  readonly url: string;
  readonly modifiers: TileOpenModifiers;
  readonly epicId: string;
  /** The canvas tab the click came from. */
  readonly viewTabId: string;
}

interface MatchedTab {
  readonly sessionId: string;
  readonly tabId: string;
  readonly url: string;
}

/**
 * Opens a URL in a browser tile (A4, B1, B4) on the host a browser opened from
 * this canvas tab goes to (`useBrowserOpenHost`): the Browsers panel's pin,
 * else this machine's own host, else the host of the tile the link is in.
 *
 * A loopback URL ({@link isLoopbackUrl}) skips that choice and opens on the
 * host of the tile the link is in - the computer the chat, terminal or
 * artifact runs on - because `localhost` there names that computer and no
 * other. Either way the tab opens the way "New browser" on that host does
 * ({@link openBrowserTabFromSessions}): a real tab when that host draws its
 * tabs on this desktop, streamed otherwise.
 *
 * A tab already showing the same page is focused instead of opening a second
 * one - that is what keeps repeated link clicks from stacking tabs and splits.
 * Only that host's tabs are matched: a tab showing the page on another
 * machine is not where the person asked for it. Middle-click bypasses the
 * match on purpose: it means "another one, in the background" (B4).
 *
 * A failure NEVER falls out to the OS browser on its own (A5). The user gets
 * the reason and an explicit "Open in browser" action, because silently
 * sending a link somewhere else is indistinguishable from the setting not
 * working - except for a loopback page on another computer
 * ({@link useIsRemoteLoopbackUrl}), which this machine's browser would load
 * from its own port, so that toast offers nothing.
 */
export function useOpenBrowserUrl(): (input: OpenBrowserUrlInput) => void {
  // Read at CLICK time, not subscribed: this hook is mounted by every link
  // surface in the app and the sessions context is a fresh object per stream
  // frame.
  const runner = use(RunnerHostContext);
  const openSnapshot = useMaybeBrowserOpenSessionsSnapshot();
  const snapshot = useMaybeBrowserSessionsSnapshot();
  const { openTile } = useEpicTileNavigation();
  const { mutateAsync: openExternal } = useOpenExternalLink();
  const isRemoteLoopback = useIsRemoteLoopbackUrl();

  return useCallback(
    (input: OpenBrowserUrlInput): void => {
      // Same-page reuse bypasses openTab, and a normal failure offers
      // to hand the URL to the OS. Neither may see a private return.
      if (refuseGuestTransport(input.url, runner)) {
        toast(CONNECTOR_GUEST_REFUSAL);
        return;
      }
      const loopback = isLoopbackUrl(input.url);
      const source =
        !loopback && sessionsOf(openSnapshot) !== null
          ? openSnapshot
          : snapshot;
      const sessions = sessionsOf(source);
      const failed = (reason: string): void => {
        if (isRemoteLoopback(input.url)) {
          toast.error(reason);
          return;
        }
        toast.error(reason, {
          action: {
            label: "Open in browser",
            onClick: () => {
              void openExternal(input.url).catch(ignoreError);
            },
          },
        });
      };
      const hostId = sessions?.hostId ?? null;
      if (
        sessions === null ||
        sessions.lifecycle !== "live" ||
        hostId === null
      ) {
        failed(browserLinkRefusal(sessions));
        return;
      }

      const open = (tab: { sessionId: string; tabId: string }): void => {
        openTile(
          browserTileIntent({
            hostId,
            sessionId: tab.sessionId,
            tabId: tab.tabId,
            // Resolved HERE rather than before the `openTab` await: the header
            // tab can close while the open is in flight, and opening into a
            // closed tab id mutates a canvas with no route (R8).
            target: currentTarget(input),
            modifiers: input.modifiers,
          }),
          "user",
        );
      };

      // Middle-click always asks for another tab, even during a pending open.
      const page = input.modifiers.middle ? null : samePageKey(input.url);
      const key = page === null ? null : `${hostId}\u0000${page}`;
      const match =
        page === null
          ? null
          : findSamePageTab(hostId, sessions.items, input.url);
      if (match !== null) {
        // A live click supersedes the queued navigation, but another section
        // may still need to join the outstanding open.
        const pending = key === null ? undefined : openTabsInFlight.get(key);
        if (pending !== undefined) pending.latestUrl = null;
        open(match);
        navigateTab(hostId, match, input.url);
        return;
      }

      openFreshBrowserTab({
        key,
        source,
        sessions,
        hostId,
        input,
        openTile,
        open,
        failed,
      });
    },
    [isRemoteLoopback, openExternal, openTile, openSnapshot, runner, snapshot],
  );
}

function openFreshBrowserTab(args: {
  readonly key: string | null;
  readonly source: BrowserSessionsSnapshot | null;
  readonly sessions: BrowserSessionsState;
  readonly hostId: string;
  readonly input: OpenBrowserUrlInput;
  readonly openTile: (intent: TileOpenIntent, provenance: "user") => unknown;
  readonly open: (tab: { sessionId: string; tabId: string }) => void;
  readonly failed: (reason: string) => void;
}): void {
  const { sessions, hostId, key, source, input, openTile, open, failed } = args;
  const reportFailure = (cause: unknown): void => {
    failed(
      cause instanceof Error ? cause.message : "Couldn't open a browser tab.",
    );
  };
  const joined = key === null ? undefined : openTabsInFlight.get(key);
  if (joined !== undefined) {
    joined.latestUrl = samePageTarget(
      joined.latestUrl ?? joined.url,
      input.url,
    );
  }
  if (!canPlacePendingTile(currentTarget(input), input.modifiers)) {
    const promise =
      joined?.promise ?? openBrowserTabFromSessions(sessions, null, input.url);
    if (key !== null && joined === undefined) {
      registerInFlightOpen(key, hostId, source, {
        url: input.url,
        latestUrl: null,
        pendingNode: null,
        promise,
      });
    }
    void promise
      .then((opened) => {
        if (opened !== null) open(opened);
      })
      .catch(reportFailure);
    return;
  }

  if (joined !== undefined) {
    joinInFlightBrowserOpen({ joined, input, openTile, open });
    return;
  }

  const pending = preparePendingBrowserTile(sessions, input.url);
  openTile(
    browserNodeTileIntent({
      node: pending.node,
      target: currentTarget(input),
      modifiers: input.modifiers,
    }),
    "user",
  );
  if (!pending.observe()) return;

  const request = pending.request.send();
  if (key !== null) {
    registerInFlightOpen(key, hostId, source, {
      url: input.url,
      latestUrl: null,
      pendingNode: pending.node,
      promise: request,
    });
  }
  void request.catch(reportFailure);
}

function joinInFlightBrowserOpen(args: {
  readonly joined: InFlightBrowserOpen;
  readonly input: OpenBrowserUrlInput;
  readonly openTile: (intent: TileOpenIntent, provenance: "user") => unknown;
  readonly open: (tab: { sessionId: string; tabId: string }) => void;
}): void {
  const { joined, input, openTile, open } = args;
  const target = currentTarget(input);
  if (
    joined.pendingNode !== null &&
    hasTileInTarget(joined.pendingNode.id, target)
  ) {
    openTile(
      browserNodeTileIntent({
        node: joined.pendingNode,
        target,
        modifiers: input.modifiers,
      }),
      "user",
    );
    return;
  }
  void joined.promise
    .then((opened) => {
      if (opened !== null) open(opened);
    })
    .catch(ignoreError);
}

interface InFlightBrowserOpen {
  readonly url: string;
  latestUrl: string | null;
  readonly pendingNode: PendingBrowserSessionTileRef | null;
  readonly promise: Promise<{
    readonly sessionId: string;
    readonly tabId: string;
  } | null>;
}

/**
 * `openTab` requests that have not settled yet, keyed by host + page (B4).
 *
 * The snapshot only learns about a new tab when the session frame lands, so
 * two clicks on the same link inside that window would each see no match and
 * mint their own host tab - and, holding different tab ids, defeat the tile
 * dedupe as well. Joining the outstanding request makes the second click
 * focus what the first one opened.
 */
const openTabsInFlight = new Map<string, InFlightBrowserOpen>();

function registerInFlightOpen(
  key: string,
  hostId: string,
  source: BrowserSessionsSnapshot | null,
  entry: InFlightBrowserOpen,
): void {
  openTabsInFlight.set(key, entry);
  const forget = (): void => {
    if (openTabsInFlight.get(key) === entry) openTabsInFlight.delete(key);
  };
  // Navigate once, even when several clicks joined before the tab opened.
  void entry.promise.then((opened) => {
    forget();
    const { url, latestUrl } = entry;
    if (opened === null || latestUrl === null || latestUrl === url) return;
    const current = sessionsOf(source);
    if (current?.hostId !== hostId) return;
    const tab = current.items
      .find((item) => item.sessionId === opened.sessionId)
      ?.tabs.find((item) => item.tabId === opened.tabId);
    // The session can publish a navigation before acknowledging the open.
    if (
      tab !== undefined &&
      (samePageKey(tab.url) !== samePageKey(url) ||
        hashOf(tab.url) !== hashOf(url))
    )
      return;
    navigateTab(hostId, { ...opened, url: tab?.url ?? url }, latestUrl);
  }, forget);
}

// A click may change the fragment of a secure page, but never downgrade it.
function samePageTarget(from: string, to: string): string {
  return isSecurityUpgrade(to, from) ? from.split("#", 1)[0] + hashOf(to) : to;
}

function canPlacePendingTile(
  target: TileOpenTarget,
  modifiers: TileOpenModifiers,
): boolean {
  if (opensAsPip(modifiers)) return false;
  if (modifiers.middle) {
    if (!("tabId" in target)) return false;
    const canvas = useEpicCanvasStore.getState().canvasByTabId[target.tabId];
    return canvas !== undefined && canvas.root !== null;
  }
  return true;
}

function opensAsPip(modifiers: TileOpenModifiers): boolean {
  if (modifiers.middle || modifiers.shift || isMobileViewport()) {
    return false;
  }
  return (
    tilePlacementForCategory(
      useSettingsStore.getState().tilePlacement,
      "browser",
    ) === "pip"
  );
}

function hasTileInTarget(tileId: string, target: TileOpenTarget): boolean {
  if (!("tabId" in target)) return false;
  const canvas = useEpicCanvasStore.getState().canvasByTabId[target.tabId];
  if (canvas === undefined) return false;
  return collectPanes(canvas.root).some((pane) =>
    pane.tabInstanceIds.some(
      (instanceId) => canvas.tilesByInstanceId[instanceId]?.id === tileId,
    ),
  );
}

/**
 * Why a link could not open in a browser tile. Traycer cloud's sessions are
 * refused before they open: browsers run on a computer, so the way on is one.
 */
function browserLinkRefusal(sessions: BrowserSessionsState | null): string {
  if (sessions?.hostId === POOL_HOST_ID) {
    return "Connect a computer to open links in Traycer's browser.";
  }
  return sessions?.lifecycle === "unsupported"
    ? browserSessionsRefusal(sessions)
    : "Browsers aren't connected on this host yet.";
}

/**
 * Whether `url` is an http(s) page on a loopback address - `localhost` (or a
 * `*.localhost` name), `127.0.0.1`, `[::1]`, or the `0.0.0.0` and `[::]` a
 * server listening on every interface prints - on any port or path: a page
 * only the computer the link came from can serve.
 */
function isLoopbackUrl(url: string): boolean {
  const parsed = parseHttpUrl(url);
  return parsed !== null && loopbackAddressOf(parsed.hostname) !== null;
}

/**
 * Reads, at click time, whether `url` is a loopback page on another computer:
 * the one the surface it was clicked in runs on (this subtree's sessions
 * host) when that is not this machine - which on the phone and the web, with
 * no host of their own, is every computer. This machine's browser would load
 * its own port for such a page.
 */
export function useIsRemoteLoopbackUrl(): (url: string) => boolean {
  const snapshot = useMaybeBrowserSessionsSnapshot();
  return useCallback(
    (url: string): boolean => {
      const hostId = sessionsOf(snapshot)?.hostId ?? null;
      return (
        hostId !== null &&
        hostId !== readLocalHostIdSnapshot() &&
        isLoopbackUrl(url)
      );
    },
    [snapshot],
  );
}

/**
 * Deref through a plain function, not inline: React Compiler reads a
 * `.current` access inside a `useCallback` as a ref dependency and then
 * refuses to preserve the manual memo. Passing the ref object to a function
 * keeps the callback's dependency the (stable) snapshot itself, which is the
 * whole point of reading sessions at click time.
 */
function sessionsOf(
  snapshot: BrowserSessionsSnapshot | null,
): BrowserSessionsState | null {
  return snapshot?.current ?? null;
}

/**
 * The click's own canvas tab while it still exists, else the epic - which lets
 * the resolver pick (or create) a live tab instead.
 */
function currentTarget(input: OpenBrowserUrlInput): TileOpenTarget {
  const tabs = useEpicCanvasStore.getState().tabsById;
  return tabs[input.viewTabId] === undefined
    ? { epicId: input.epicId }
    : { tabId: input.viewTabId };
}

function browserTileIntent(args: {
  readonly hostId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly target: TileOpenTarget;
  readonly modifiers: TileOpenModifiers;
}): TileOpenIntent {
  return browserNodeTileIntent({
    node: makeBrowserSessionTileRef({
      hostId: args.hostId,
      sessionId: args.sessionId,
      tabId: args.tabId,
    }),
    target: args.target,
    modifiers: args.modifiers,
  });
}

function browserNodeTileIntent(args: {
  readonly node: BrowserSessionTileRef;
  readonly target: TileOpenTarget;
  readonly modifiers: TileOpenModifiers;
}): TileOpenIntent {
  return {
    node: args.node,
    target: args.target,
    // A link click is one click, so it previews like every other single click;
    // `middle` in the modifiers is what turns it into a background
    // open.
    gesture: "single",
    modifiers: args.modifiers,
    placement: null,
    dedupe: true,
    source: "direct_ui",
  };
}

/** The first live tab on this host showing the same page (B4). */
function findSamePageTab(
  hostId: string,
  items: readonly BrowserSessionInfo[],
  url: string,
): MatchedTab | null {
  const key = samePageKey(url);
  if (key === null) return null;
  const hash = hashOf(url);
  for (const session of items) {
    for (const tab of session.tabs) {
      if (tab.status === "closing" || tab.status === "crashed") continue;
      if (samePageKey(tab.url) !== key) continue;
      // Same page, but reaching the requested URL needs a navigation this tab
      // cannot perform - a different fragment, or the secure upgrade of an
      // insecure tab - and it has no way to move there: focusing it would land
      // the user on the anchor (or the insecure page) they came FROM, so let
      // the click open a fresh tab at what it asked for instead (see
      // {@link navigateTab} for which tabs can be moved).
      if (
        (hashOf(tab.url) !== hash || isSecurityUpgrade(tab.url, url)) &&
        electronTabBinding(hostId, session.sessionId, tab.tabId) === null
      ) {
        continue;
      }
      return { sessionId: session.sessionId, tabId: tab.tabId, url: tab.url };
    }
  }
  return null;
}

/**
 * Same page, different fragment: move the tab we just focused rather than
 * leaving the user on the anchor they came from (B4).
 *
 * ponytail: Electron tabs only - a headless tab is navigated through the
 * screencast control stream, which needs an armed control session on a
 * mounted tile. A headless tab on another fragment is therefore not matched
 * at all ({@link findSamePageTab}) and the click opens a fresh tab; the
 * upgrade path is a `navigateTab` frame on `browser.sessions`, after which
 * that tab can be reused like an Electron one.
 */
function navigateTab(hostId: string, tab: MatchedTab, url: string): void {
  if (hashOf(tab.url) === hashOf(url) && !isSecurityUpgrade(tab.url, url))
    return;
  const binding = electronTabBinding(hostId, tab.sessionId, tab.tabId);
  if (binding === null) return;
  void binding
    .control({ kind: "navigate", url: samePageTarget(tab.url, url) }, "app")
    .catch(ignoreError);
}
