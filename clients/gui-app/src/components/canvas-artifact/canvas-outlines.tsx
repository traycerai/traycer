import type { CanvasNote } from "@traycer/protocol/persistence/epic/canvas-layout";
import { noteName } from "@traycer/protocol/comments/canvas-comment-places";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import {
  ownsAnchoredDraft,
  useAnchoredDraftStore,
  type AnchoredDraftOwner,
} from "@/stores/comments/anchored-draft-store";
import { cn } from "@/lib/utils";
import { titleWords, useTitleWidth } from "./canvas-title-fit";

/** What a press would pick, by name: an element of a board, or a drawn item. */
export function HoverOutline({
  box,
  size,
  name,
  nameInside,
  nameMaxWidth,
}: {
  readonly box: CanvasBox;
  /** Of the whole element, of which `box` can be the part in sight. */
  readonly size: { readonly width: number; readonly height: number };
  readonly name: string;
  /** Where nothing above the box can show the name. */
  readonly nameInside: boolean;
  readonly nameMaxWidth: number | undefined;
}) {
  return (
    <div
      data-canvas-selection-outline=""
      aria-hidden="true"
      className="pointer-events-none absolute rounded-sm border-2 border-primary bg-primary/10 outline-2 outline-background motion-safe:transition-[left,top,width,height] motion-safe:duration-100 motion-safe:ease-out"
      style={{
        left: box.x,
        top: box.y,
        width: box.width,
        height: box.height,
      }}
    >
      <span
        className={cn(
          "absolute left-0 truncate rounded-sm border bg-popover px-1 font-mono text-ui-xs text-popover-foreground shadow-sm",
          nameInside ? "top-0" : "bottom-full",
        )}
        style={{ maxWidth: nameMaxWidth }}
      >
        {name} · {Math.round(size.width)}×{Math.round(size.height)}
      </span>
    </div>
  );
}

/** What is picked, or being commented on. */
export function SelectionOutline(props: { readonly box: CanvasBox }) {
  return (
    <div
      data-canvas-selection-outline=""
      className="absolute border border-primary ring-1 ring-primary bg-primary/5"
      style={{
        left: props.box.x,
        top: props.box.y,
        width: props.box.width,
        height: props.box.height,
      }}
    />
  );
}

/** A drawn item's outline: while its comment box is open here, or hovered. */
export function CanvasNoteOutline({
  epicId,
  artifactId,
  owner,
  noteId,
  note,
  size,
  hovered,
}: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly owner: AnchoredDraftOwner;
  readonly noteId: string;
  readonly note: CanvasNote;
  /** The item's box as it is shown, a resize under way included. */
  readonly size: { readonly width: number; readonly height: number };
  readonly hovered: boolean;
}) {
  const commentedOn = useAnchoredDraftStore((state) => {
    const draft = state.byEpicId[epicId];
    return (
      ownsAnchoredDraft(draft, owner) &&
      draft.artifactId === artifactId &&
      draft.anchor.kind === "canvas-point" &&
      draft.anchor.noteId === noteId
    );
  });
  // The outline of a Text goes around its words, which are measured again
  // when their font arrives.
  const width = useTitleWidth(
    note.type === "title" && (commentedOn || hovered) ? note : null,
  );
  if (!commentedOn && !hovered) return null;
  const box =
    note.type === "title"
      ? titleWords(note, size.width, width)
      : { x: 0, y: 0, ...size };
  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {commentedOn ? (
        <SelectionOutline box={box} />
      ) : (
        <HoverOutline
          box={box}
          size={box}
          name={noteName(note)}
          nameInside={false}
          nameMaxWidth={undefined}
        />
      )}
    </div>
  );
}
