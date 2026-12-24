import { followInsertedIds } from "@/lib/comments/board-file-order";
import { CanvasCommentAction } from "./canvas-comments";
import {
  type AnchoredDraftOwner,
  ownsAnchoredDraft,
  useAnchoredDraftStore,
} from "@/stores/comments/anchored-draft-store";
import { useSyncExternalStore, type ReactNode } from "react";
import type { CanvasAnnotationScope } from "./canvas-annotation-action";
import type {
  CanvasFrameRegistry,
  CanvasSelectionFrame,
} from "./canvas-frame-registry";
import { CanvasSelectionOverlay } from "./canvas-selection-overlay";
import {
  sameCanvasElement,
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";
import { useCanvasBoardDocument } from "./use-canvas-board-document";
import {
  canvasSourceElement,
  type CanvasBoardDocument,
} from "./canvas-board-document";
import {
  CanvasRetypeFields,
  type RetypeField,
  type RetypeRequest,
} from "./canvas-retype-fields";
import type { LiveBoardRevisions } from "./live-board-revisions";
import { useCanvasEditComputerNeeded } from "./use-artboard-edit";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import {
  CANVAS_SCRIPT_TEXT_NOTE,
  canvasRetypeTarget,
} from "./canvas-inline-text-edit";
import { selectCanvasParentElement } from "./canvas-select-parent";

/** The request to retype what is selected, also where the page took in another
 * edit since. */
function currentRetype(
  selection: CanvasSelection | null,
  entry: CanvasSelectionFrame,
  generation: number,
): RetypeRequest | null {
  const request = entry.retype;
  if (
    selection === null ||
    request === null ||
    request.generation !== generation ||
    request.sha256 === null ||
    entry.sha256 !== selection.servedSha256 ||
    entry.bridge === null ||
    entry.bridge !== request.bridge
  )
    return null;
  const asked = followInsertedIds(
    { ...selection, servedSha256: request.sha256, element: request.element },
    selection.servedSha256,
  );
  return asked !== null && sameCanvasElement(asked.element, selection.element)
    ? request
    : null;
}

/** The field a request opens, or `null` where its text cannot be retyped. */
function retypeField(
  request: RetypeRequest | null,
  selection: CanvasSelection | null,
  document: CanvasBoardDocument | undefined,
  registry: CanvasFrameRegistry,
): RetypeField | null {
  if (
    request === null ||
    selection === null ||
    document?.sha256 !== selection.servedSha256
  )
    return null;
  const source = canvasSourceElement(
    registry.parsedText(selection.boardPath, document.text),
    selection.element,
  );
  const target = source === null ? null : canvasRetypeTarget(source);
  return target === null ? null : { request, selection, target };
}

/** Whether the page shows the text of the file, so no script changed it. */
function showsSourceText(field: RetypeField | null): boolean {
  return (
    field !== null &&
    field.request.element.textSnapshot?.content === field.target.text
  );
}

/** What a double-click shows instead of a field where no field can open. */
function RetypeRefusal(props: {
  readonly pending: boolean;
  readonly computerNeeded: boolean;
  readonly field: RetypeField | null;
}) {
  if (props.computerNeeded)
    return (
      <EditingStatus>
        <ComputerNeededState testId="canvas-retype-computer-needed" />
      </EditingStatus>
    );
  let message = "Ask the agent to change this element.";
  if (props.pending) message = "Opening text…";
  else if (props.field !== null) message = CANVAS_SCRIPT_TEXT_NOTE;
  return <EditingStatus>{message}</EditingStatus>;
}

/** Why a retype opened no editor, where the editor would have been. */
function EditingStatus(props: { readonly children: ReactNode }) {
  return (
    <div
      role="status"
      className="canvas-nopan touch-auto absolute left-2 top-2 z-30 rounded border bg-popover p-2 text-ui-xs pointer-events-auto"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {props.children}
    </div>
  );
}
/** Shift+Enter's target: the selected element's parent, except mid-retype. */
function selectParentAction(
  selection: CanvasSelection | null,
  request: CanvasSelectionFrame["retype"],
  registry: CanvasFrameRegistry,
): (() => void) | null {
  if (selection === null || request !== null) return null;
  return () => {
    void selectCanvasParentElement(selection, registry);
  };
}
function boardSelection(
  state: { selection: CanvasSelection | null },
  artifactId: string,
  boardPath: string,
): CanvasSelection | null {
  return state.selection?.artifactId === artifactId &&
    state.selection.boardPath === boardPath
    ? state.selection
    : null;
}
export function CanvasEditingOverlay(
  props: AnchoredDraftOwner & {
    readonly scope: CanvasAnnotationScope;
    readonly boardPath: string;
    readonly registry: CanvasFrameRegistry;
    readonly revisions: LiveBoardRevisions;
    /** See `CanvasSelectionOverlay`'s `pointerInPage`. */
    readonly pointerInPage: boolean;
    readonly onPick: (path: string, point: { x: number; y: number }) => void;
    readonly onRetire: (path: string) => void;
    readonly onEscape: () => void;
  },
) {
  useSyncExternalStore(props.registry.subscribe, props.registry.getSnapshot);
  const selection = useCanvasSelectionStore((state) =>
    boardSelection(state, props.scope.artifactId, props.boardPath),
  );
  const generation = useCanvasSelectionStore((state) => state.generation);
  const document = useCanvasBoardDocument(
    props.scope.artifactId,
    props.boardPath,
    props.registry,
    selection !== null,
  );
  // Retyping saves through an element edit, which needs a computer.
  const computerNeeded = useCanvasEditComputerNeeded();
  // A comment draft box open for this tile stands in for the action bar: the
  // box offers the same actions, so the two together would show them twice.
  // The bar is painted invisible rather than unmounted, so its send keeps
  // which chat it attached to, and it shows again when the box closes, since
  // the element is still selected.
  const draftOpen = useAnchoredDraftStore((state) =>
    ownsAnchoredDraft(state.byEpicId[props.scope.epicId], props),
  );
  const { registry, boardPath } = props;
  const entry = useSyncExternalStore(registry.subscribe, () =>
    registry.get(boardPath),
  );
  const request = currentRetype(selection, entry, generation);
  // Comment mode comes from the registry this component already subscribes
  // to, not a prop: a memoized board node can render before the editor's
  // effect publishes the new view, and a prop captured then would stay stale.
  const commenting = props.registry.view?.commenting === true;
  const field = retypeField(request, selection, document.data, registry);
  const opened = !computerNeeded && showsSourceText(field) ? field : null;
  // Beside the selection's own controls, which go with the selection.
  const unsaved = (
    <CanvasRetypeFields
      opened={commenting ? null : opened}
      artifactId={props.scope.artifactId}
      boardPath={boardPath}
      revisions={props.revisions}
    />
  );
  if (commenting)
    return (
      <>
        <CanvasSelectionOverlay
          {...props}
          commenting
          hideAction
          onSelectParent={null}
        />
        {unsaved}
      </>
    );
  const selectParent = selectParentAction(selection, request, props.registry);
  const controls =
    request === null || opened !== null ? null : (
      <RetypeRefusal
        pending={document.isPending}
        computerNeeded={computerNeeded}
        field={field}
      />
    );
  return (
    <>
      <CanvasSelectionOverlay
        {...props}
        controls={controls}
        actionControls={
          request === null && selection !== null ? (
            <CanvasCommentAction
              scope={props.scope}
              tileId={props.tileId}
              commentCardId={props.commentCardId}
              selection={selection}
              registry={props.registry}
            />
          ) : null
        }
        onSelectParent={selectParent}
        hideAction={request !== null}
        concealAction={draftOpen}
      />
      {unsaved}
    </>
  );
}
