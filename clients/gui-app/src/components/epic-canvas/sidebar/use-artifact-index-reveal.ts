import { useCallback, useEffect, useState } from "react";
import { epicIndexSelectionPositionKey } from "@traycer/protocol/host/epic/index-questions";
import {
  EPIC_INDEX_MAX_LEVELS,
  type EpicIndexLevelKey,
  type EpicIndexLevelRow,
  type EpicIndexLocatedAnswer,
  type EpicIndexPosition,
  type EpicIndexSort,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  canonicalIndexLevelKey,
  indexLevelOf,
  indexLevelRowAt,
  type IndexLevel,
} from "@/stores/epics/artifact-index/artifact-index-store";
import type {
  ArtifactIndexSession,
  IndexLevelHold,
} from "@/stores/epics/artifact-index/artifact-index-session";
import { useActiveEpicArtifactId } from "@/stores/epics/canvas/store";
import { useActiveLeftPanelId } from "@/stores/epics/left-panel-store";
import {
  clearSidebarNodeRevealRequest,
  useSidebarNodeRevealRequest,
  useSidebarNodeRevealStore,
  type SidebarNodeRevealRequest,
} from "@/stores/epics/sidebar-node-reveal-store";

type LocatedSteps = Extract<
  EpicIndexLocatedAnswer,
  { result: "found" }
>["steps"];

interface RevealOffset {
  readonly session: ArtifactIndexSession;
  readonly level: EpicIndexLevelKey;
  readonly offset: number;
  readonly request: SidebarNodeRevealRequest;
  readonly authorityEpoch: string | null;
  readonly steps: LocatedSteps;
}

function rowMatches(
  row: EpicIndexLevelRow,
  next: EpicIndexPosition | undefined,
  level: EpicIndexPosition,
  target: string,
): boolean {
  if (next === undefined)
    return row.row === "artifact" && row.artifact.id === target;
  if (next.kind === "artifact")
    return row.row === "artifact" && row.artifact.id === next.artifactId;
  if (next.kind === "root" || row.row !== "folder") return false;
  const parent = level.kind === "folder" ? level.parent : level;
  return (
    epicIndexSelectionPositionKey({
      kind: "folder",
      parent,
      path: row.path,
    }) === epicIndexSelectionPositionKey(next)
  );
}

function readOffset(
  session: ArtifactIndexSession,
  hold: IndexLevelHold,
  offset: number,
  signal: AbortSignal,
): Promise<EpicIndexLevelRow | null> {
  return new Promise((resolve) => {
    const finish = (row: EpicIndexLevelRow | null): void => {
      unsubscribe();
      signal.removeEventListener("abort", onAbort);
      resolve(row);
    };
    const onAbort = (): void => finish(null);
    const check = (): void => {
      const level = indexLevelOf(session.store.getState(), hold.canonicalKey);
      if (level === null || level.revision === null || level.total === null)
        return;
      if (offset >= level.total) {
        finish(null);
        return;
      }
      const at = indexLevelRowAt(level, offset);
      if (at?.current) finish(at.row);
    };
    const unsubscribe = session.store.subscribe(check);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    else check();
  });
}

export function completeArtifactIndexReveal(
  tabId: string,
  request: SidebarNodeRevealRequest,
): void {
  if (
    useSidebarNodeRevealStore.getState().requestsByViewTabId[tabId] === request
  ) {
    clearSidebarNodeRevealRequest(tabId, request.nonce);
  }
}

type RevealStatus = "waiting" | "moved" | "ready";

function checkedStepStatus(input: {
  readonly level: IndexLevel | null;
  readonly step: LocatedSteps[number];
  readonly next: EpicIndexPosition | undefined;
  readonly target: string;
  readonly deepPath: boolean;
}): RevealStatus {
  const { level, step, next, target, deepPath } = input;
  if (level === null || level.total === null) return "waiting";
  if (step.offset >= level.total) return "moved";
  const at = indexLevelRowAt(level, step.offset);
  const retainedAncestor = next !== undefined && level.revision === null;
  if (at !== null && (at.current || retainedAncestor)) {
    return rowMatches(at.row, next, step.position, target) ? "ready" : "moved";
  }
  // A deep path's checked anchors have no live window of their own. If a
  // shared watch gives one a new revision, ask again for the path.
  return deepPath && next !== undefined && level.revision !== null
    ? "moved"
    : "waiting";
}

/** Confirm the checked path while the viewport catches up. Previously read
 * ancestor anchors still place the path when they fall outside coverage. */
export function revealOffsetStatus(reveal: RevealOffset): RevealStatus {
  const state = reveal.session.store.getState();
  if (state.authorityEpoch !== reveal.authorityEpoch) return "moved";
  const deepPath = reveal.steps.length >= EPIC_INDEX_MAX_LEVELS;
  let status: RevealStatus = "ready";
  for (const [index, step] of reveal.steps.entries()) {
    const level = indexLevelOf(
      state,
      canonicalIndexLevelKey({
        position: step.position,
        sort: reveal.level.sort,
      }),
    );
    const checked = checkedStepStatus({
      level,
      step,
      next: reveal.steps.at(index + 1)?.position,
      target: reveal.request.nodeId,
      deepPath,
    });
    if (checked === "moved") return "moved";
    if (checked === "waiting") status = "waiting";
  }
  return status;
}

interface ArtifactIndexReveal {
  readonly reveal: RevealOffset | null;
  readonly restart: () => void;
}

export function useArtifactIndexReveal(
  session: ArtifactIndexSession | null,
  sort: EpicIndexSort,
  tabId: string,
  expand: (position: EpicIndexPosition) => void,
): ArtifactIndexReveal {
  const activeId = useActiveEpicArtifactId(tabId);
  const request = useSidebarNodeRevealRequest(tabId);
  const activePanel = useActiveLeftPanelId(tabId);
  const revealRequest =
    activePanel === "artifacts" && request?.localChat === false
      ? request
      : null;
  const nodeId = revealRequest?.nodeId ?? activeId;
  const [reveal, setReveal] = useState<RevealOffset | null>(null);
  const [requestAttempt, setRequestAttempt] = useState(0);
  const restart = useCallback(() => {
    setReveal(null);
    setRequestAttempt((previous) => previous + 1);
  }, []);
  useEffect(() => {
    if (session === null || nodeId === null) return;
    const attachedSession = session;
    const controller = new AbortController();
    const purpose = `sidebar:${tabId}`;
    const holds: IndexLevelHold[] = [];
    const release = (): void => {
      for (const hold of holds.splice(0)) hold.release();
    };

    async function checkPath(
      steps: LocatedSteps,
      target: string,
    ): Promise<string | null> {
      const keepAncestorWindows =
        revealRequest !== null && steps.length < EPIC_INDEX_MAX_LEVELS;
      for (const [index, step] of steps.entries()) {
        const level = { position: step.position, sort };
        const hold = attachedSession.holdLevel(level);
        holds.push(hold);
        hold.setWindow({ start: step.offset, end: step.offset + 1 });
        const row = await readOffset(
          attachedSession,
          hold,
          step.offset,
          controller.signal,
        );
        if (controller.signal.aborted) return null;
        const next = steps.at(index + 1)?.position;
        if (row === null || !rowMatches(row, next, step.position, target)) {
          return JSON.stringify(step);
        }
        if (next !== undefined) {
          hold.setAnchors([step.offset]);
          if (!keepAncestorWindows) hold.setWindow(null);
          expand(next);
        }
      }
      return null;
    }

    async function locate(target: string): Promise<boolean> {
      let rejectedStep: string | null = null;
      const cancelled = (): boolean => controller.signal.aborted;
      while (!cancelled()) {
        const outcome = await attachedSession.locate(purpose, target, sort);
        if (cancelled() || outcome.kind !== "answer") return false;
        if (outcome.answer.result !== "found") {
          if (revealRequest !== null)
            completeArtifactIndexReveal(tabId, revealRequest);
          return false;
        }
        const steps = outcome.answer.steps;
        const { authorityEpoch } = attachedSession.store.getState();
        const rejection = await checkPath(steps, target);
        if (cancelled()) return false;
        if (
          attachedSession.store.getState().authorityEpoch !== authorityEpoch
        ) {
          release();
          continue;
        }
        if (rejection === null) {
          const last = steps.at(-1);
          if (revealRequest !== null && last !== undefined) {
            setReveal({
              session: attachedSession,
              level: { position: last.position, sort },
              offset: last.offset,
              request: revealRequest,
              authorityEpoch,
              steps,
            });
          }
          return true;
        }
        if (rejection === rejectedStep) return false;
        rejectedStep = rejection;
        release();
      }
      return false;
    }

    // Keep the explicit target held until the viewport has taken it over.
    void locate(nodeId).then((found) => {
      if (!found || revealRequest === null) release();
    });
    return () => {
      controller.abort();
      attachedSession.cancelLocate(purpose);
      release();
    };
  }, [session, sort, tabId, expand, nodeId, revealRequest, requestAttempt]);

  if (
    reveal === null ||
    reveal.session !== session ||
    reveal.request !== revealRequest ||
    canonicalIndexLevelKey({ position: reveal.level.position, sort }) !==
      canonicalIndexLevelKey(reveal.level)
  ) {
    return { reveal: null, restart };
  }
  return { reveal, restart };
}
