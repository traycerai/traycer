import { useEffect, useState, type ReactNode } from "react";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";

/** The record of the artifact `page`, whose files are the sha256 of each path. */
export function savedArtifact(
  kind: "html" | "canvas",
  files: Readonly<Record<string, string>>,
): ArtifactProjection {
  return {
    id: "page",
    kind,
    title: "Report",
    folderName: "report",
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
    head: {
      files: Object.fromEntries(
        Object.entries(files).map(([path, sha256]) => [
          path,
          {
            sha256,
            byteLength: 1,
            mediaType: "text/html",
            status: "published",
          },
        ]),
      ),
      capturedAt: 1,
    },
  };
}

/**
 * A wrapper that opens an indexed task on the records it saved, with
 * `artifact` in them. The records then leave, and its index is what says which
 * artifacts there are, from `attachIndex` on. What it returns to call is for
 * use inside `act`.
 */
export function createSavedRecords(artifact: ArtifactProjection): {
  readonly OpensOnSavedRecords: (props: {
    readonly children: ReactNode;
  }) => ReactNode;
  readonly attachIndex: () => void;
  /** The records, still the whole list, no longer have the artifact. */
  readonly removeRecord: () => void;
  /** As when another computer's session takes over: no way to read is known. */
  readonly withholdMode: () => void;
  readonly loseAccess: () => void;
} {
  let attach: (() => void) | null = null;
  let remove: (() => void) | null = null;
  let withhold: (() => void) | null = null;
  let lose: (() => void) | null = null;
  const mounted = (act: (() => void) | null): void => {
    if (act === null) throw new Error("the saved records are not mounted");
    act();
  };
  function OpensOnSavedRecords(props: {
    readonly children: ReactNode;
  }): ReactNode {
    const handle = useMaybeOpenEpicHandle();
    const served = useMaybeEpicStore(
      (state) => state.artifactRecordMode?.pair === "state2Index1",
      false,
    );
    const [opened, setOpened] = useState(false);
    useEffect(() => {
      if (handle === null || !served || attach !== null) return;
      const { artifactRecordMode, artifacts } = handle.store.getState();
      attach = () => handle.store.setState({ artifactRecordMode, artifacts });
      remove = () =>
        handle.store.setState({ artifacts: { byId: {}, allIds: [] } });
      withhold = () =>
        handle.store.setState({
          artifactRecordMode: null,
          artifactRecordDisplayMode: null,
          artifacts: { byId: {}, allIds: [] },
        });
      lose = () => handle.store.setState({ accessLost: true });
      handle.store.setState({
        artifactRecordMode: WHOLE_LIST_MODE,
        artifacts: { byId: { [artifact.id]: artifact }, allIds: [artifact.id] },
      });
      setOpened(true);
    }, [handle, served]);
    return opened ? props.children : null;
  }
  return {
    OpensOnSavedRecords,
    attachIndex: () => mounted(attach),
    removeRecord: () => mounted(remove),
    withholdMode: () => mounted(withhold),
    loseAccess: () => mounted(lose),
  };
}
