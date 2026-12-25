import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { createPageFindAdapter } from "@/components/epic-canvas/tile-find/page-find-adapter";
import {
  TileFindContext,
  type TileFindContextValue,
} from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import {
  TileDocumentFindContext,
  type TileDocumentFind,
} from "@/components/epic-canvas/tile-find/tile-document-find-context";
import { TileFindBar } from "@/components/epic-canvas/tile-find/tile-find-bar";
import {
  TilePageFindContext,
  type TilePageFind,
} from "@/components/epic-canvas/tile-find/tile-page-find-context";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { cn } from "@/lib/utils";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  createUnavailableTileFindAdapter,
  type TileFindAdapter,
  useTileFindStore,
} from "@/stores/tile-find";

interface TileFindScopeProps {
  /** The tile find is scoped to: a canvas tile, or a surface that hosts one tile's content (a bot's session). */
  readonly node: Pick<EpicCanvasTileRef, "instanceId" | "id" | "type">;
  readonly viewTabId: string;
  readonly tileId: string;
  readonly epicId: string;
  readonly isActive: boolean;
  readonly children: ReactNode;
}

/**
 * How far down the tile a document's toolbar ends. The bar moves down by this
 * much and is not drawn again elsewhere: a document that loads, or is replaced
 * by its next version, leaves the cursor alone.
 */
function useBottomInTile(
  toolbar: HTMLElement | null,
  tileRef: RefObject<HTMLElement | null>,
): number {
  const [bottom, setBottom] = useState(0);
  useLayoutEffect(() => {
    const tile = tileRef.current;
    const viewer = toolbar?.parentElement ?? null;
    if (tile === null || toolbar === null || viewer === null) return undefined;
    const measure = (): void => {
      setBottom(
        toolbar.getBoundingClientRect().bottom -
          tile.getBoundingClientRect().top,
      );
    };
    measure();
    // The viewer changes size with whatever comes and goes above it.
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);
    observer.observe(viewer);
    return () => observer.disconnect();
  }, [toolbar, tileRef]);
  return bottom;
}

export function TileFindScope(props: TileFindScopeProps): ReactNode {
  const { node, viewTabId, tileId, epicId, isActive, children } = props;
  const paneFocused = usePaneFocused();
  const registerTarget = useTileFindStore((state) => state.registerTarget);
  const unregisterTargetRef = useRef<(() => void) | null>(null);
  const activeAdapterRef = useRef<TileFindAdapter | null>(null);
  const adapterRegistrationIdRef = useRef(0);
  const mountedRef = useRef(false);
  const [barHost, setBarHost] = useState<HTMLElement | null>(null);
  const pageFind = useMemo<TilePageFind | null>(
    () =>
      node.type === "html" || node.type === "canvas"
        ? {
            adapter: createPageFindAdapter({
              tileInstanceId: node.instanceId,
              tileKind: node.type,
            }),
            setBarHost,
          }
        : null,
    [node.instanceId, node.type],
  );
  const tileRef = useRef<HTMLDivElement | null>(null);
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  const toolbarBottom = useBottomInTile(toolbar, tileRef);
  const documentFind = useMemo<TileDocumentFind>(
    () => ({ tileKind: node.type, setToolbar }),
    [node.type],
  );
  const defaultAdapter = useMemo(
    () =>
      pageFind?.adapter ??
      createUnavailableTileFindAdapter({
        tileInstanceId: node.instanceId,
        tileKind: node.type,
        message: null,
      }),
    [node.instanceId, node.type, pageFind],
  );

  const unregisterCurrentTarget = useCallback((): void => {
    unregisterTargetRef.current?.();
    unregisterTargetRef.current = null;
  }, []);

  const registerAdapterTarget = useCallback(
    (nextAdapter: TileFindAdapter): void => {
      unregisterCurrentTarget();
      activeAdapterRef.current = nextAdapter;
      unregisterTargetRef.current = registerTarget({
        tileInstanceId: node.instanceId,
        contentId: node.id,
        viewTabId,
        tileId,
        epicId,
        tileKind: node.type,
        isEligible: isActive && paneFocused,
        adapter: nextAdapter,
      });
    },
    [
      epicId,
      isActive,
      node.id,
      node.instanceId,
      node.type,
      paneFocused,
      registerTarget,
      tileId,
      unregisterCurrentTarget,
      viewTabId,
    ],
  );

  const registerAdapter = useCallback(
    (nextAdapter: TileFindAdapter) => {
      adapterRegistrationIdRef.current += 1;
      const registrationId = adapterRegistrationIdRef.current;
      registerAdapterTarget(nextAdapter);
      return () => {
        if (adapterRegistrationIdRef.current !== registrationId) return;
        if (!mountedRef.current) return;
        registerAdapterTarget(defaultAdapter);
      };
    },
    [defaultAdapter, registerAdapterTarget],
  );

  const contextValue = useMemo<TileFindContextValue>(
    () => ({
      tileInstanceId: node.instanceId,
      registerAdapter,
    }),
    [node.instanceId, registerAdapter],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      unregisterCurrentTarget();
    };
  }, [unregisterCurrentTarget]);

  useEffect(() => {
    const activeAdapter = activeAdapterRef.current;
    if (
      activeAdapter !== null &&
      activeAdapter.tileInstanceId === node.instanceId
    ) {
      registerAdapterTarget(activeAdapter);
    } else {
      registerAdapterTarget(defaultAdapter);
    }
  }, [defaultAdapter, node.instanceId, registerAdapterTarget]);

  // A canvas has the bar only in a board's full view, which takes it in.
  const overlayBar =
    node.type === "canvas" ? null : (
      <TileFindBar
        tileInstanceId={node.instanceId}
        top={toolbar === null ? undefined : `calc(${toolbarBottom}px + 0.5rem)`}
      />
    );
  const placedBar =
    barHost === null
      ? overlayBar
      : createPortal(
          <TileFindBar tileInstanceId={node.instanceId} placement="row" />,
          barHost,
        );

  return (
    <TileFindContext.Provider value={contextValue}>
      <div
        ref={tileRef}
        className={cn("relative flex h-full min-h-0 w-full flex-1 flex-col")}
        data-testid="tile-find-scope"
        data-tile-find-scope=""
        data-tile-instance-id={node.instanceId}
        data-tile-kind={node.type}
        data-view-tab-id={viewTabId}
        data-tile-id={tileId}
        data-epic-id={epicId}
        data-active={isActive ? "true" : "false"}
      >
        {node.type === "comm-graph" ? (
          <TileFindBar tileInstanceId={node.instanceId} placement="row" />
        ) : null}
        <TilePageFindContext value={pageFind}>
          <TileDocumentFindContext value={documentFind}>
            {children}
          </TileDocumentFindContext>
        </TilePageFindContext>
        {node.type === "comm-graph" ? null : placedBar}
      </div>
    </TileFindContext.Provider>
  );
}
