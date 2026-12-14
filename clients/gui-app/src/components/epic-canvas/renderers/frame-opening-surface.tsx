import { openingPaneStage } from "@/lib/perf/task-open";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { Button } from "@/components/ui/button";
import { BrowserSessionTile } from "./browser-session-tile";
import { BoundSimulatorTile } from "@/components/simulator-tile/simulator-tile";
import {
  afterVisibleFrame,
  type PaintedFrame,
} from "@/lib/browser-view/sessions/frame-paint";
import {
  dropLastView,
  lastViewAgeMs,
  retainLastView,
  useLastView,
} from "@/lib/browser-view/sessions/peek-frame-cache";
import {
  useMaybeOpenEpicHandle,
  useOpenEpicHandle,
} from "@/providers/use-open-epic-handle";
import type {
  ResolvedBrowserSessionTileRef,
  SimulatorTileRef,
} from "@/stores/epics/canvas/types";
import type { SelectedPaneProps } from "../opening/selected-pane";
import {
  preparedViewer,
  type FrameTile,
  type Prepared,
} from "./frame-opening-prepare";
import { useRevealChatInTab } from "./use-reveal-chat-in-tab";

type Pane = SelectedPaneProps<FrameTile>;

type ChatDestination = Pick<Pane, "epicId" | "viewTabId">;

export function FrameOpenChat(pane: ChatDestination) {
  const handle = useMaybeOpenEpicHandle();
  return handle?.epicId === pane.epicId ? (
    <OpenChat {...pane} />
  ) : (
    <Button data-pane-navigation="" variant="outline" size="sm" disabled>
      Open chat
    </Button>
  );
}

function OpenChat(pane: ChatDestination) {
  const handle = useOpenEpicHandle();
  const reveal = useRevealChatInTab(pane);
  const chatId = useStore(handle.store, (state) =>
    state.chats.allIds.find((id) => {
      const chat = state.chats.byId[id];
      return (
        chat.ownedByViewer &&
        !chat.pendingMove &&
        chat.archivedAt === null &&
        chat.hostId !== null
      );
    }),
  );
  return (
    <Button
      data-pane-navigation=""
      variant="outline"
      size="sm"
      disabled={!chatId}
      onClick={() => {
        if (!chatId || pane.epicId !== handle.epicId) return;
        const { byId } = handle.store.getState().chats;
        if (!Object.hasOwn(byId, chatId)) return;
        const chat = byId[chatId];
        if (
          chat.ownedByViewer &&
          !chat.pendingMove &&
          chat.archivedAt === null &&
          chat.hostId !== null
        )
          reveal(chat.id);
      }}
    >
      Open chat
    </Button>
  );
}

function sameFrameScope(pane: Pane, prepared: Prepared): boolean {
  return (
    prepared.account !== null &&
    pane.request.home.kind !== "resolve" &&
    pane.request.environmentId === pane.grant.environmentId
  );
}

function LastView({ pane, prepared }: { pane: Pane; prepared: Prepared }) {
  const { key, start } = prepared;
  const proof =
    sameFrameScope(pane, prepared) && pane.preview?.content.kind === "lastView"
      ? pane.preview.content.reuse
      : null;
  const entry = useLastView(key, proof, start);
  const { signal, discard, phase, onPaint, opening } = pane;
  const image = useRef<HTMLImageElement>(null);
  const [age, setAge] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!entry) {
      if (phase === "preview") {
        dropLastView(key);
        discard();
      }
      return;
    }
    const element = image.current;
    if (element === null) return;
    const hide = () => {
      element.removeAttribute("src");
      element.hidden = true;
    };
    const failed = () => {
      hide();
      dropLastView(key);
      if (phase === "preview") discard();
    };
    const current = () =>
      !signal.aborted &&
      !entry.eviction.signal.aborted &&
      opening.permits() &&
      element.currentSrc === entry.src &&
      element.complete &&
      element.naturalWidth > 0 &&
      element.naturalHeight > 0;
    let cancel: (() => void) | undefined;
    const update = () => setAge(Math.ceil(lastViewAgeMs(entry) / 1000));
    const loaded = () => {
      if (!current()) return;
      update();
      cancel?.();
      if (phase === "preview")
        cancel = afterVisibleFrame(element, current, (visible) => {
          if (visible) onPaint();
          else failed();
        });
    };
    if (entry.eviction.signal.aborted || signal.aborted) return hide();
    entry.eviction.signal.addEventListener("abort", hide);
    signal.addEventListener("abort", hide);
    element.addEventListener("load", loaded);
    element.addEventListener("error", failed);
    if (element.complete) loaded();
    const timer = window.setInterval(update, 1000);
    return () => {
      window.clearInterval(timer);
      cancel?.();
      entry.eviction.signal.removeEventListener("abort", hide);
      signal.removeEventListener("abort", hide);
      element.removeEventListener("load", loaded);
      element.removeEventListener("error", failed);
    };
  }, [entry, key, phase, signal, opening, discard, onPaint]);
  if (!entry) return null;
  return (
    <>
      <img
        ref={image}
        src={entry.src}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="pointer-events-none absolute inset-0 size-full object-contain select-none"
      />
      {age === null ? null : (
        <span className="pointer-events-none absolute top-2 left-2 z-10 rounded bg-background/95 px-2 py-1 text-ui-xs">
          Last view · {age}s ago
        </span>
      )}
    </>
  );
}

interface LiveProps {
  pane: Pane;
  painted: PaintedFrame;
  reset: () => void;
  enabled: boolean;
}

function BrowserFrames({
  pane,
  reset,
  node,
  prepared,
  painted,
  enabled,
}: LiveProps & {
  node: ResolvedBrowserSessionTileRef;
  prepared: Extract<Prepared, { kind: "browser" }>;
}) {
  const { signal, viewId } = pane;
  const viewer = useMemo(
    () => ({
      signal,
      mediaId: viewId,
      attach: prepared.attach,
      painted,
      reset,
    }),
    [signal, prepared, painted, viewId, reset],
  );
  return (
    <BrowserSessionTile
      node={node}
      viewTabId={pane.viewTabId}
      paneId={pane.tileId}
      epicId={pane.epicId}
      isActive={pane.isActive}
      opening={{
        client: pane.client,
        viewer,
        viewerId: prepared.viewerId,
        enabled,
        fail: pane.fail,
      }}
    />
  );
}

function SimulatorFrames({
  pane,
  reset,
  node,
  prepared,
  painted,
  enabled,
}: LiveProps & {
  node: SimulatorTileRef;
  prepared: Extract<Prepared, { kind: "simulator" }>;
}) {
  const { dispatch, fail } = pane;
  const viewer = useMemo(
    () => ({
      attach: prepared.attach,
      painted,
      reset,
      fail,
      canAct: () => dispatch.allows(dispatch.begin()),
    }),
    [prepared, painted, reset, fail, dispatch],
  );
  return (
    <BoundSimulatorTile
      node={node}
      viewTabId={pane.viewTabId}
      tileId={pane.tileId}
      epicId={pane.epicId}
      opening={{ client: pane.client, viewer, enabled }}
    />
  );
}

function LiveFrames({
  pane,
  reset,
  prepared,
  painted,
  enabled,
}: LiveProps & { prepared: Prepared }) {
  const node = pane.node;
  if (
    node.type === "browser-session" &&
    !node.pending &&
    prepared.kind === "browser"
  )
    return (
      <BrowserFrames
        pane={pane}
        node={node}
        prepared={prepared}
        painted={painted}
        reset={reset}
        enabled={enabled}
      />
    );
  if (node.type === "simulator" && prepared.kind === "simulator")
    return (
      <SimulatorFrames
        pane={pane}
        node={node}
        prepared={prepared}
        painted={painted}
        reset={reset}
        enabled={enabled}
      />
    );
  return null;
}

export function FrameOpeningSurface(pane: Pane) {
  const { signal, opening, phase, dispatch, onPaint, fail } = pane;
  const prepared = preparedViewer(signal);
  const reusable = prepared !== undefined && sameFrameScope(pane, prepared);
  const [shown, setShown] = useState(false);
  const reset = useCallback(() => {
    if (prepared) dropLastView(prepared.key);
    setShown(false);
  }, [prepared]);
  const painted = useCallback<PaintedFrame>(
    (image, width, height) => {
      if (!prepared || signal.aborted || !opening.permits()) return;
      setShown(true);
      if (image === null || !reusable) dropLastView(prepared.key);
      else
        retainLastView(prepared.key, prepared.start, image, { width, height });
    },
    [opening, prepared, signal, reusable],
  );
  const confirmed =
    pane.authoritative === signal &&
    (phase === "confirmed" || phase === "live");
  useLayoutEffect(() => {
    if (!prepared || (phase === "confirmed" && !confirmed)) return fail();
    if (shown && phase === "confirmed") onPaint();
  }, [prepared, phase, confirmed, shown, onPaint, fail]);
  const enabled =
    confirmed && shown && phase === "live" && dispatch.allows(dispatch.begin());
  useLayoutEffect(() => {
    if (enabled) openingPaneStage(pane, "actions");
  }, [enabled, pane]);
  if (!prepared || signal.aborted) return null;
  return (
    <div className="relative flex size-full min-h-0 flex-col bg-canvas">
      <div className="relative min-h-0 flex-1">
        {!shown && <LastView pane={pane} prepared={prepared} />}
        {confirmed ? (
          <div
            className="absolute inset-0 flex flex-col"
            inert={!enabled}
            onKeyDownCapture={(event) => {
              if (event.repeat) event.stopPropagation();
            }}
          >
            <LiveFrames
              pane={pane}
              prepared={prepared}
              painted={painted}
              reset={reset}
              enabled={enabled}
            />
          </div>
        ) : null}
      </div>
      {!shown && (
        <div
          data-open-fallback={pane.preview === null ? "" : undefined}
          className="flex justify-center p-2"
        >
          <FrameOpenChat epicId={pane.epicId} viewTabId={pane.viewTabId} />
        </div>
      )}
    </div>
  );
}
