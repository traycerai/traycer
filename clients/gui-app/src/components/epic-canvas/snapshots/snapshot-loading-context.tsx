import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useState, type ReactNode } from "react";
import {
  useTaskMoveStatus,
  useTaskOutcome,
} from "@/hooks/epic/use-task-computer-move";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { SnapshotErrorBanner } from "@/components/epic-canvas/snapshots/snapshot-error-banner";
import {
  SnapshotLoadingContext,
  useSnapshotLoading,
  useSnapshotShown,
  type SnapshotLoadingContextValue,
} from "@/components/epic-canvas/snapshots/snapshot-loading-context-value";

interface SnapshotLoadingProviderProps {
  readonly value: SnapshotLoadingContextValue;
  readonly children: ReactNode;
}

function sameTask(
  a: OpenEpicStoreHandle | null,
  b: OpenEpicStoreHandle | null,
) {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.epicId === b.epicId &&
      a.userId === b.userId &&
      a.hostId === b.hostId)
  );
}

function useSnapshotPresentation({
  snapshotLoaded,
  snapshotFetchError,
}: SnapshotLoadingContextValue) {
  const handle = useMaybeOpenEpicHandle();
  const outcome = useTaskOutcome();
  const move = useTaskMoveStatus();
  const moving = move !== null && !move.silent;
  const [last, setLast] = useState({
    handle,
    loaded: snapshotLoaded,
    covered: moving,
  });
  const same = sameTask(last.handle, handle);
  const refused = outcome?.answer === "refused";
  const keepShown = (move !== null || refused) && same && last.loaded;
  const loaded = snapshotLoaded || keepShown;
  // Only the failure of this return belongs to the canvas. A successful
  // snapshot or a different task restores independent sidebar errors.
  const covered =
    moving ||
    (same && last.covered && (!snapshotLoaded || snapshotFetchError !== null));
  if (
    last.handle !== handle ||
    loaded !== last.loaded ||
    covered !== last.covered
  )
    setLast({ handle, loaded, covered });
  return { refused, covered, keepShown, moving };
}

export function SnapshotLoadingProvider(props: SnapshotLoadingProviderProps) {
  const { refused, covered, keepShown, moving } = useSnapshotPresentation(
    props.value,
  );
  const { snapshotLoaded, snapshotFetchError } = props.value;
  let value = props.value;
  if (refused) {
    value = {
      snapshotLoaded: false,
      snapshotFetchError: null,
      canvasOwnsFailure: true,
      refused: true,
    };
  } else if (covered) {
    value = {
      snapshotLoaded,
      keepShown,
      canvasOwnsFailure: true,
      snapshotFetchError: moving ? null : snapshotFetchError,
    };
  }
  return (
    <SnapshotLoadingContext.Provider value={value}>
      {props.children}
    </SnapshotLoadingContext.Provider>
  );
}

interface SnapshotGateProps {
  readonly skeleton: ReactNode;
  readonly children: ReactNode;
}

export function SnapshotGate(props: SnapshotGateProps) {
  const { snapshotFetchError, canvasOwnsFailure, refused } =
    useSnapshotLoading();
  const shown = useSnapshotShown();
  if (refused) return null;
  if (snapshotFetchError !== null) {
    if (canvasOwnsFailure) return null;
    return (
      <SnapshotErrorBanner error={snapshotFetchError} className={undefined} />
    );
  }
  if (!shown) return props.skeleton;
  return props.children;
}
