import { CanvasCommentAction } from "./canvas-comments";
import {
  type AnchoredDraftOwner,
  ownsAnchoredDraft,
  useAnchoredDraftStore,
} from "@/stores/comments/anchored-draft-store";
import { useState, useSyncExternalStore, type ReactNode } from "react";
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
import { CanvasInlineTextEditor } from "./canvas-inline-text-editor";
import { useCanvasEditComputerNeeded } from "./use-artboard-edit";
import { ComputerNeededState } from "@/components/host/computer-needed-state";
import { canvasRetypeTarget } from "./canvas-inline-text-edit";
import { CANVAS_SCRIPT_TEXT_NOTE } from "./canvas-text-validation";
import type { CanvasElementLocator } from "@/lib/sandbox/canvas-bridge";
import { CanvasStructureOverlay } from "./canvas-structure-overlay";
import { selectCanvasParentElement } from "./canvas-select-parent";

function currentRetype(
  selection: CanvasSelection | null,
  entry: CanvasSelectionFrame,
  generation: number,
  dismissed: string | null,
) {
  const request = entry.retype;
  if (
    selection === null ||
    request === null ||
    request.id === dismissed ||
    request.generation !== generation ||
    request.sha256 !== selection.servedSha256 ||
    entry.sha256 !== request.sha256 ||
    entry.bridge === null ||
    entry.bridge !== request.bridge ||
    !sameCanvasElement(request.element, selection.element)
  )
    return null;
  return request;
}
async function readRetypeText(context: {
  readonly registry: CanvasFrameRegistry;
  readonly selection: CanvasSelection;
  readonly request: NonNullable<CanvasSelectionFrame["retype"]>;
}): Promise<string | null> {
  const { registry, selection, request } = context;
  const isCurrent = (): boolean => {
    const entry = registry.get(selection.boardPath);
    return (
      entry.retype?.id === request.id &&
      entry.bridge === request.bridge &&
      entry.sha256 === request.sha256
    );
  };
  if (!isCurrent()) return null;
  const { tid, marker } = request.element;
  let locator: CanvasElementLocator;
  if (tid !== null) locator = { tid };
  else if (marker !== null) locator = { marker };
  else return null;
  const element = await request.bridge.describeElement(locator);
  return element !== null &&
    isCurrent() &&
    sameCanvasElement(request.element, element)
    ? (element.textSnapshot?.content ?? null)
    : null;
}
function EditingControls(props: {
  readonly selection: CanvasSelection;
  readonly document: CanvasBoardDocument | undefined;
  readonly pending: boolean;
  readonly request: CanvasSelectionFrame["retype"];
  readonly registry: CanvasFrameRegistry;
  readonly onClose: () => void;
}) {
  const request = props.request;
  // Retyping saves through an element edit, which needs a computer.
  const computerNeeded = useCanvasEditComputerNeeded();
  if (request === null) return null;
  if (computerNeeded)
    return (
      <EditingStatus>
        <ComputerNeededState testId="canvas-retype-computer-needed" />
      </EditingStatus>
    );
  const source =
    props.document?.sha256 === props.selection.servedSha256
      ? canvasSourceElement(props.document, props.selection.element)
      : null;
  const target = source === null ? null : canvasRetypeTarget(source);
  const liveText =
    target === null ? null : (request.element.textSnapshot?.content ?? null);
  if (target !== null && liveText === target.text)
    return (
      <CanvasInlineTextEditor
        key={request.id}
        selection={props.selection}
        target={target}
        readText={() =>
          readRetypeText({
            registry: props.registry,
            selection: props.selection,
            request,
          })
        }
        onClose={props.onClose}
      />
    );
  let message = "Ask the agent to change this element.";
  if (props.pending) message = "Opening text…";
  else if (target !== null) message = CANVAS_SCRIPT_TEXT_NOTE;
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
    /** See `CanvasSelectionOverlay`'s `pointerInPage`. */
    readonly pointerInPage: boolean;
    readonly onPick: (
      path: string,
      point: { x: number; y: number; additive?: boolean },
    ) => void;
    readonly onRetire: (path: string) => void;
    readonly onEscape: () => void;
  },
) {
  useSyncExternalStore(props.registry.subscribe, props.registry.getSnapshot);
  const selection = useCanvasSelectionStore((state) =>
    boardSelection(state, props.scope.artifactId, props.boardPath),
  );
  const generation = useCanvasSelectionStore((state) => state.generation);
  const additional = useCanvasSelectionStore(
    (state) => state.additionalElements,
  );
  const document = useCanvasBoardDocument(
    props.scope.artifactId,
    props.boardPath,
    props.registry,
    selection !== null,
  );
  const [dismissed, setDismissed] = useState<string | null>(null);
  // A comment draft box open for this tile stands in for the action bar: the
  // box offers the same actions, so the two together would show them twice.
  // The bar is painted invisible rather than unmounted, so its send keeps
  // which chat it attached to, and it shows again when the box closes, since
  // the element is still selected.
  const draftOpen = useAnchoredDraftStore((state) =>
    ownsAnchoredDraft(state.byEpicId[props.scope.epicId], props),
  );
  const entry = props.registry.get(props.boardPath);
  const request = currentRetype(selection, entry, generation, dismissed);
  const boardDocument = document.data ?? null;
  // Comment mode comes from the registry this component already subscribes
  // to, not a prop: a memoized board node can render before the editor's
  // effect publishes the new view, and a prop captured then would stay stale.
  const commenting = props.registry.view?.commenting === true;
  if (commenting)
    return (
      <CanvasSelectionOverlay
        {...props}
        commenting
        hideAction
        hideHandles
        onSelectParent={null}
      />
    );
  const selectParent = selectParentAction(selection, request, props.registry);
  const controls =
    selection === null ? null : (
      <EditingControls
        key={
          request === null
            ? `${selection.servedSha256}:${selection.element.marker}:${selection.textRange?.start}:${selection.textRange?.end}`
            : request.id
        }
        selection={selection}
        document={document.data}
        pending={document.isPending}
        request={request}
        registry={props.registry}
        onClose={() => setDismissed(request?.id ?? null)}
      />
    );
  return (
    <CanvasSelectionOverlay
      {...props}
      controls={
        <>
          {controls}
          {selection !== null && request === null ? (
            <CanvasStructureOverlay
              selection={selection}
              registry={props.registry}
              document={boardDocument}
            />
          ) : null}
        </>
      }
      actionControls={
        request === null && selection !== null && additional.length === 0 ? (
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
      hideAction={request !== null || additional.length > 0}
      concealAction={draftOpen}
      hideHandles
    />
  );
}
