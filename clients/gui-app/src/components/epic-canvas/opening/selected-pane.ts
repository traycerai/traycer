import { createContext, use } from "react";
import type { AppLogFields } from "@/lib/logger";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { OpenViewClient } from "@traycer-clients/shared/host-transport/open-view-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  OpenViewBinding,
  OpenViewCut,
  OpenViewMaterial,
  OpenViewPage,
  OpenViewRead,
  OpenViewRequest,
  OpenViewServerFrame,
} from "@traycer/protocol/host/open-view";
import type { TileRenderArgs } from "@/components/epic-canvas/renderers/tile-render";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

/** Capture at gesture start. A command must also pass allows at dispatch. */
export interface PaneDispatch {
  readonly begin: () => symbol | null;
  readonly allows: (gesture: symbol | null) => boolean;
}

export const PaneDispatchContext = createContext<PaneDispatch | null>(null);

export function usePaneDispatch(): PaneDispatch | null {
  return use(PaneDispatchContext);
}

export interface PanePreparation<
  R extends EpicCanvasTileRef = EpicCanvasTileRef,
> extends TileRenderArgs<R> {
  readonly request: OpenViewRequest;
  readonly binding: OpenViewBinding;
  readonly opening: OpenViewClient;
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly subscriberId: string;
  readonly readId: string | null;
  readonly signal: AbortSignal;
  readonly apply: (
    subscriberId: string,
    cut: OpenViewCut,
    payload: unknown,
  ) => void;
  readonly stage: (read: OpenViewRead, payload: unknown) => void;
  readonly fail: () => void;
}

/** This component is mounted once under a fresh grant, through takeover. */
export interface SelectedPaneProps<
  R extends EpicCanvasTileRef = EpicCanvasTileRef,
> extends PanePreparation<R> {
  readonly attemptId: string;
  readonly viewId: string;
  readonly grant: Extract<OpenViewServerFrame, { kind: "granted" }>;
  readonly phase: "waiting" | "preview" | "confirmed" | "live";
  readonly dispatch: PaneDispatch;
  readonly preview: OpenViewPage | null;
  readonly pendingRead: {
    readonly read: OpenViewRead;
    readonly material: OpenViewMaterial;
  } | null;
  readonly authoritative: unknown;
  readonly cut: OpenViewCut | null;
  readonly anchor: (anchor: string) => void;
  readonly page: (cursor: string) => void;
  readonly discard: () => void;
  readonly onPaint: () => void;
  /** A checked renderer has its own error and recovery. No content was painted. */
  readonly onUnavailable?: () => void;
  /** For virtualized content, require the same visible target across a paint. */
  readonly onPaintWhen?: (target: () => HTMLElement | null) => () => void;
  /** Lazily supplies surface-specific state if the pane stays unready past the delay threshold. */
  readonly registerPaintDiagnostic?: (
    diagnose: () => AppLogFields,
  ) => () => void;
  readonly retry: () => void;
}

export const OpeningTargets = createContext<
  ((id: string, element: HTMLElement) => () => void) | null
>(null);
