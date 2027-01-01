import { use, useEffect, useState, type ReactNode } from "react";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import {
  ArtifactIndexDisplaySessionContext,
  ArtifactIndexSessionContext,
} from "@/stores/epics/artifact-index/artifact-index-session-context";

/**
 * A wrapper that takes the task's index away from what is below, as a move to
 * another computer does: no session, and a task store that, like a new
 * handle's, cannot say yet how the task is read. `detach` is for use inside
 * `act`, and `false` gives both back.
 */
export function createDetachableIndex(): {
  readonly DetachableIndex: (props: {
    readonly children: ReactNode;
  }) => ReactNode;
  readonly detach: (detached: boolean) => void;
} {
  let apply: ((detached: boolean) => void) | null = null;
  function DetachableIndex(props: { readonly children: ReactNode }): ReactNode {
    const session = use(ArtifactIndexSessionContext);
    const display = use(ArtifactIndexDisplaySessionContext);
    const handle = useMaybeOpenEpicHandle();
    const [detached, setDetached] = useState(false);
    useEffect(() => {
      if (handle === null) return;
      let restore: (() => void) | null = null;
      apply = (next) => {
        if (next) {
          const { artifactRecordMode, artifactRecordDisplayMode } =
            handle.store.getState();
          // A session served meanwhile has said its own mode, which stays.
          restore = () => {
            if (handle.store.getState().artifactRecordMode !== null) return;
            handle.store.setState({
              artifactRecordMode,
              artifactRecordDisplayMode,
            });
          };
          handle.store.setState({
            artifactRecordMode: null,
            artifactRecordDisplayMode: null,
          });
        } else {
          restore?.();
        }
        setDetached(next);
      };
    }, [handle]);
    return (
      <ArtifactIndexSessionContext value={detached ? null : session}>
        <ArtifactIndexDisplaySessionContext value={detached ? null : display}>
          {props.children}
        </ArtifactIndexDisplaySessionContext>
      </ArtifactIndexSessionContext>
    );
  }
  return {
    DetachableIndex,
    detach: (detached) => {
      if (apply === null) throw new Error("the index wrapper is not mounted");
      apply(detached);
    },
  };
}
