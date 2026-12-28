import {
  useId,
  useState,
  type ComponentProps,
  type ReactNode,
  type UIEvent,
} from "react";
import type { FileDiffContentsLoader } from "@pierre/diffs";
import type { GitGetFileDiffResponse } from "@traycer/protocol/host";
import {
  DiffContentFrame,
  DiffContentPrimitive,
  type DiffContentFrameFileIdentity,
} from "@/components/diff/diff-content-primitive";
import { TruncatedBanner } from "./truncated-banner";
import type { DiffClickToEditAdapter } from "@/components/diff/use-diff-click-to-edit";
import type { FileEditRuntimeState } from "@/lib/workspace/file-edit-runtime";

interface FileDiffContentProps {
  readonly diff: GitGetFileDiffResponse;
  readonly fileIdentity: DiffContentFrameFileIdentity | null;
  /** Zero-byte file - see `DiffContentPrimitiveProps.isEmptyFile`. */
  readonly isEmptyFile: boolean;
  readonly mode: "split" | "unified";
  readonly wordWrap: boolean;
  readonly backgrounds: boolean;
  readonly lineNumbers: boolean;
  readonly indicatorStyle: "bars" | "classic" | "none";
  readonly loadDiffFiles?: FileDiffContentsLoader;
  readonly onLoadFull: () => void;
  readonly sizing: "fill" | "content";
  readonly scrollContainerRef:
    | ((element: HTMLDivElement | null) => void)
    | null;
  readonly onScroll: ((event: UIEvent<HTMLDivElement>) => void) | null;
  readonly editState?: FileEditRuntimeState | null;
  readonly editStatus?: ReactNode;
  readonly editAdapter?: DiffClickToEditAdapter;
  readonly editSession?: NonNullable<
    ComponentProps<typeof DiffContentPrimitive>["editSession"]
  >;
}

/**
 * Live Git diff renderer. Maps the host `git.getFileDiff` response onto the
 * shared `DiffContentPrimitive`, layering the Git-specific truncated banner on
 * top. The cache scope keys on the file path + both OIDs so the
 * parse cache invalidates on file/oid change.
 */
export function FileDiffContent(props: FileDiffContentProps) {
  // A changed draft needs a fresh cache scope even if Git still reports
  // the old OID. An unchanged comparison keeps its expanded context.
  const surface = useId();
  const editing = props.editSession !== undefined;
  const discardedRevision = props.editState?.discardedRevision;
  const contentRevision = props.editState?.contentRevision;
  const [session, setSession] = useState({
    editing,
    generation: 0,
    discardedRevision,
    contentRevision,
    mount: 0,
  });
  if (session.editing !== editing) {
    const changed = !editing && session.contentRevision !== contentRevision;
    const discarded =
      !editing && session.discardedRevision !== discardedRevision;
    setSession({
      editing,
      discardedRevision,
      contentRevision,
      // Use disk can come from a peer. Remove discarded rows immediately,
      // but keep the scroll position and expanded lines on ordinary release.
      mount: discarded ? session.mount + 1 : session.mount,
      generation: changed ? session.generation + 1 : session.generation,
    });
  }
  const stagedOid = props.diff.stagedOid ?? "null";
  const worktreeOid = props.diff.worktreeOid ?? "null";
  const comparison = `${props.diff.filePath}:${stagedOid}:${worktreeOid}`;
  const cacheScope =
    session.generation === 0
      ? comparison
      : `${comparison}:${surface}:${session.generation}`;

  return (
    <>
      {props.editStatus}
      <DiffContentFrame
        sizing={props.sizing}
        scrollContainerRef={props.scrollContainerRef}
        onScroll={props.onScroll}
        onKeyDownCapture={props.editAdapter?.onKeyDownCapture}
        onPointerDownCapture={props.editAdapter?.onPointerDownCapture}
        editorBoundary={editing}
        fileIdentity={props.fileIdentity}
        banner={
          props.diff.isTruncated ? (
            <TruncatedBanner
              truncatedAfterBytes={props.diff.truncatedAfterBytes ?? 0}
              onLoadFull={props.onLoadFull}
            />
          ) : null
        }
      >
        <DiffContentPrimitive
          key={session.mount}
          patch={props.diff.patch}
          cacheScope={cacheScope}
          mode={props.mode}
          wordWrap={props.wordWrap}
          backgrounds={props.backgrounds}
          lineNumbers={props.lineNumbers}
          indicatorStyle={props.indicatorStyle}
          fileHeaders={false}
          loadDiffFiles={props.loadDiffFiles}
          editAdapter={props.editAdapter}
          editSession={props.editSession}
          isEmptyFile={props.isEmptyFile}
        />
      </DiffContentFrame>
    </>
  );
}
