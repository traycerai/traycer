import { v4 as uuidv4 } from "uuid";
import { useShallow } from "zustand/react/shallow";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, type MouseEvent } from "react";
import { useCanvasHostId } from "@/components/epic-canvas/hooks/use-canvas-host-id";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import { listedChatOwner } from "@/lib/canvas/tile-open/listed-chat-owner";
import {
  epicNodeRefForIndexArtifact,
  epicNodeTargetForNodeId,
} from "@/lib/epic-selectors";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { useArtifactPinOn } from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  drawableIndexArtifact,
  liveIndexArtifact,
} from "@/stores/epics/artifact-index/pinned-artifact";
import {
  navigateToTabIntent,
  openOrFocusEpicIntent,
} from "@/lib/tab-navigation";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { EpicArtifactRef, EpicNodeRef } from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * The click handler a legacy `<traycer-*>` reference component runs, or `null`
 * when the reference is not openable. A `null` handler is the single signal the
 * component uses to fall back to plain label text - so missing ids and a
 * same-epic node that does not resolve degrade the chip to inert text rather
 * than a dead click.
 */
export type TraycerReferenceOpenHandler =
  | ((event: MouseEvent<HTMLElement>) => void)
  | null;

/**
 * What `useTraycerReferenceOpenHandler` resolves in a single render pass:
 *
 * - `onOpen` - the click handler (or `null` when the reference is not
 *   openable, the single signal the chip uses to degrade to plain text).
 * - `sameEpicNodeRef` - the resolved `EpicNodeRef` for a `same-epic-node`
 *   target, `null` for `navigate` (cross-epic) and `none`. This is the ONLY
 *   case a chip may become a drag source: drag eligibility is narrower than
 *   click (which is also non-null for cross-epic navigation), so the resolved
 *   ref is surfaced here for the chip to gate on.
 * - `withheld` - the target is an artifact drawn from its last answer while
 *   the index can't confirm it: the chip stays, and `onOpen` opens nothing.
 */
export interface TraycerReferenceOpenState {
  readonly onOpen: TraycerReferenceOpenHandler;
  readonly sameEpicNodeRef: EpicNodeRef | null;
  readonly withheld: boolean;
}

/**
 * What a click on the reference should do, resolved once in render:
 *
 * - `none` - not openable (missing ids, a same-epic node that does not resolve
 *   / has no active host). The handler is `null` and the chip renders plain
 *   text.
 * - `same-epic-node` - open the resolved node as a replaceable preview tile in
 *   the open epic's current tab.
 * - `navigate` - navigate to the target epic and focus it, reusing
 *   `focusArtifactId` for a node; `traycer-epic` carries `undefined`.
 */
type OpenTarget =
  | { readonly kind: "none" }
  | {
      readonly kind: "same-epic-node";
      readonly epicId: string;
      readonly ref: EpicNodeRef;
    }
  | {
      readonly kind: "navigate";
      readonly epicId: string;
      readonly focusArtifactId: string | undefined;
    };

/**
 * Builds the open/navigate handler shared by every legacy `<traycer-*>`
 * reference component. The tags embed the real ids, so opening is render-time
 * only - there is no migration and no new route params.
 *
 * - `nodeId` is the embedded spec / ticket / chat id; pass `null` for
 *   `<traycer-epic>`, which focuses the epic without an artifact.
 * - SAME epic (`epicId` === the currently-open epic): resolve `nodeId` against
 *   the open-epic projection via `epicNodeRefForNodeId` and open it as a
 *   replaceable preview tile. A `null` ref (not yet projected / not openable)
 *   yields a `null` handler so the chip stays plain text.
 * - CROSS epic: navigate to the target epic and reuse `focusArtifactId =
 *   nodeId` (the auto-open path already opens chat tiles, so chats reuse
 *   `focusArtifactId`; no `focusChatId`) with a fresh `focusedAt` so a
 *   re-click after closing the tab re-opens it. `<traycer-epic>` passes no
 *   artifact id and only focuses the epic.
 *
 * These components live in the global `DEFAULT_COMPONENTS` map and may render
 * where no `<EpicSessionProvider>` exists: with no open epic every reference
 * is a cross-epic one and navigates.
 */
export function useTraycerReferenceOpenHandler(input: {
  readonly epicId: string | undefined;
  readonly nodeId: string | undefined;
  /**
   * Whether this reference type opens a node (spec / ticket / chat). When
   * `true`, a missing or empty `nodeId` makes the reference non-openable. When
   * `false` (`traycer-epic`), the reference focuses the epic with no node.
   */
  readonly requiresNode: boolean;
  /**
   * Whether `nodeId` names an artifact (spec / ticket) rather than a chat. In
   * a task read through the index lane, an artifact reference resolves from
   * its pin.
   */
  readonly nodeIsArtifact: boolean;
}): TraycerReferenceOpenState {
  const handle = useMaybeOpenEpicHandle();
  const activeHostId = useCanvasHostId();
  const navigate = useNavigate();
  const { openTile } = useEpicTileNavigation();
  const activeSession = useArtifactIndexSession();
  const indexSession = useArtifactIndexDisplaySession();
  const pinnedNodeId =
    indexSession !== null &&
    input.nodeIsArtifact &&
    handle !== null &&
    input.epicId === handle.epicId &&
    input.nodeId !== undefined &&
    input.nodeId.length > 0
      ? input.nodeId
      : null;
  const pinned = useArtifactPinOn(indexSession, pinnedNodeId, "row");
  const withheld =
    pinnedNodeId !== null &&
    (activeSession === null || liveIndexArtifact(pinned) === null);

  const projected = useMaybeEpicStore(
    useShallow((state) =>
      handle !== null &&
      handle.epicId === input.epicId &&
      input.nodeId !== undefined &&
      input.nodeId.length > 0 &&
      activeHostId !== null &&
      pinnedNodeId === null
        ? epicNodeTargetForNodeId(
            state,
            input.nodeId,
            activeHostId,
            getEpicSessionHandleHostId(handle),
          )
        : null,
    ),
    null,
  );
  const target = resolveOpenTarget({
    projected,
    epicId: input.epicId,
    nodeId: input.nodeId,
    requiresNode: input.requiresNode,
    handle,
    activeHostId,
    pinned:
      pinnedNodeId === null
        ? null
        : { artifact: drawableIndexArtifact(pinned) },
  });

  const handler = useCallback(
    (event: MouseEvent<HTMLElement>): void => {
      event.preventDefault();
      event.stopPropagation();
      if (withheld) return;
      switch (target.kind) {
        case "none":
          return;
        case "same-epic-node": {
          // A single click on the reference: the resolver turns that into the
          // epic's current tab, with the preview/permanent call left to the
          // placement settings.
          openTile(
            {
              node: target.ref,
              chatOwnerUserId: listedChatOwner(target.epicId, target.ref),
              target: { epicId: target.epicId },
              gesture: "single",
              modifiers: modifiersFromMouseEvent(event),
              placement: null,
              dedupe: true,
              source: "direct_ui",
            },
            "user",
          );
          return;
        }
        case "navigate":
          // `focusArtifactId` opens chat tiles too; `traycer-epic` passes
          // `undefined`. A fresh `focusedAt` re-opens a closed tab on
          // re-click.
          navigateToTabIntent(
            navigate,
            openOrFocusEpicIntent({
              epicId: target.epicId,
              focus: {
                focusedAt: Date.now(),
                focusArtifactId: target.focusArtifactId,
                focusAgentPublicId: undefined,
                focusThreadId: undefined,
                migrationSource: undefined,
              },
            }),
            undefined,
          );
          return;
      }
    },
    [target, navigate, openTile, withheld],
  );

  // Only a resolved `same-epic-node` surfaces a ref; `navigate` and `none`
  // yield `null`, so the chip can gate drag to the same-epic case alone.
  const sameEpicNodeRef = target.kind === "same-epic-node" ? target.ref : null;

  if (target.kind === "none")
    return { onOpen: null, sameEpicNodeRef: null, withheld: false };
  return { onOpen: handler, sameEpicNodeRef, withheld };
}

/**
 * Resolve, once in render, what a click should do. All "not openable" cases
 * collapse to `none`; the redundant guard layers the handler used to repeat are
 * encoded here a single time.
 */
function resolveOpenTarget(input: {
  readonly epicId: string | undefined;
  readonly nodeId: string | undefined;
  readonly requiresNode: boolean;
  readonly projected: Omit<EpicArtifactRef, "instanceId"> | null;
  readonly handle: OpenEpicStoreHandle | null;
  readonly activeHostId: string | null;
  /**
   * The node's pin, where it is read from one (an artifact of a task read
   * through the index lane); `null` for a chat or a task that is not. A pin
   * with no artifact to draw leaves the reference plain text.
   */
  readonly pinned: { readonly artifact: EpicIndexArtifact | null } | null;
}): OpenTarget {
  const { epicId, nodeId, requiresNode, handle, activeHostId, pinned } = input;

  // An empty embedded id is treated as missing.
  const normalizedNodeId =
    nodeId === undefined || nodeId.length === 0 ? null : nodeId;

  // Base usability: an epic id and - for node refs - a node id.
  if (epicId === undefined || epicId.length === 0) return { kind: "none" };
  if (requiresNode && normalizedNodeId === null) return { kind: "none" };

  // SAME-epic NODE: resolve the node against its pin (an artifact of a task
  // read through the index lane) or the open-epic projection, and open it as
  // a preview tile. A node that does not resolve (deleted / not yet
  // projected / not openable) or a missing active host degrades to plain text.
  // An epic-only reference (no node id) falls through to navigate even for the
  // open epic, re-focusing it harmlessly rather than dead-clicking.
  if (
    handle !== null &&
    epicId === handle.epicId &&
    normalizedNodeId !== null
  ) {
    if (activeHostId === null) return { kind: "none" };
    let ref: EpicNodeRef | null;
    if (pinned === null) {
      ref =
        input.projected === null
          ? null
          : { ...input.projected, instanceId: uuidv4() };
    } else {
      ref =
        pinned.artifact === null
          ? null
          : epicNodeRefForIndexArtifact(pinned.artifact, activeHostId);
    }
    if (ref === null) return { kind: "none" };
    return { kind: "same-epic-node", epicId, ref };
  }

  // CROSS epic (or same-epic epic-only focus): navigate + focus. `traycer-epic`
  // carries no artifact id.
  return {
    kind: "navigate",
    epicId,
    focusArtifactId: normalizedNodeId ?? undefined,
  };
}
