import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import {
  applyCanvasEdit,
  canvasFieldWrites,
  canvasItem,
  canvasItemsOnPage,
  canvasPage,
  type CanvasEditFrame,
  type CanvasFields,
  type CanvasItemRef,
} from "./canvas-edit";

/** Made with the edit and the same on every resend of it. */
export interface CanvasEditStamp {
  readonly editedAt: number;
  /** The Records position of the snapshot the edit was made on. */
  readonly basePosition: number;
}

export interface OutstandingCanvasCommand {
  /** Its number on the current open, or null until it is sent there. */
  readonly editSeq: number | null;
  readonly stamp: CanvasEditStamp;
  readonly frame: CanvasEditFrame;
}

interface KeptCanvasCommand extends OutstandingCanvasCommand {
  /** To any peer, on any open. */
  readonly sent: boolean;
  /**
   * The items of `frame` as a peer can show them without anyone else's change:
   * as they were before this edit, and before each own edit it replaced.
   */
  readonly before: readonly CanvasLayoutSnapshot[];
}

/**
 * The canvas edits the task's peer has not answered, in the order they were
 * made, with only the latest value of each item and field.
 */
export class CanvasOutstandingCommands {
  private commands: readonly KeptCanvasCommand[] = [];

  /** Whether any edit is kept. A missed automatic fit is not one to keep. */
  get hasEdits(): boolean {
    return this.commands.some(({ frame }) => !isAutomatic(frame));
  }

  /** Whether the person has edits to lose: ones no peer has saved up to now. */
  hasEditsAfter(savedEditSeq: number): boolean {
    return this.commands.some(
      ({ frame, editSeq }) =>
        !isAutomatic(frame) && (editSeq === null || editSeq > savedEditSeq),
    );
  }

  /**
   * `layouts` is the canvas the edit is sent on top of: as the peer serves it,
   * and with the earlier edits applied. Null when no peer can take the edit.
   */
  add(
    command: OutstandingCanvasCommand,
    layouts: readonly CanvasLayoutSnapshot[] | null,
  ): void {
    const { frame } = command;
    const before = (layouts ?? []).map((layout) => itemsOf(layout, frame));
    const kept = isAutomatic(frame)
      ? this.commands
      : this.commands.flatMap((earlier) => {
          const rest = withoutReplaced(earlier.frame, frame);
          if (rest === earlier.frame) return [earlier];
          before.push(...earlier.before);
          return rest === null ? [] : [{ ...earlier, frame: rest }];
        });
    this.commands = [...kept, { ...command, sent: layouts !== null, before }];
  }

  /** Everything up to `editSeq` on the current open needs nothing more. */
  answeredThrough(editSeq: number): void {
    this.commands = this.commands.filter(
      (command) => command.editSeq === null || command.editSeq > editSeq,
    );
  }

  refused(editSeq: number): void {
    this.commands = this.commands.filter(
      (command) => command.editSeq !== editSeq,
    );
  }

  /**
   * The commands to send on a new open, numbered in order. A computer orders
   * edits by arrival, not by when they were made, so there an edit that was
   * sent before goes out only where nobody else has changed the canvas since.
   * The pool compares the times itself.
   */
  startOpen(
    hostId: string,
    served: CanvasLayoutSnapshot,
    nextEditSeq: () => number,
  ): readonly (OutstandingCanvasCommand & { readonly editSeq: number })[] {
    let current = served;
    const sending = this.commands.flatMap((command, at) => {
      const compares = command.sent && hostId !== POOL_HOST_ID;
      const wanted = withoutTakenBack(
        command.frame,
        this.commands.slice(at + 1),
        current,
      );
      const frame =
        compares && wanted !== null
          ? withoutOthersChanges(wanted, current, command.before)
          : wanted;
      if (frame === null) return [];
      // What a peer shows later can be someone else's change.
      const before = command.sent
        ? command.before
        : [...command.before, itemsOf(served, frame), itemsOf(current, frame)];
      current = applyCanvasEdit(current, frame);
      const editSeq = nextEditSeq();
      return [{ ...command, frame, before, editSeq, sent: true }];
    });
    this.commands = sending;
    return sending;
  }

  /** The open these were sent on is gone, and its numbers with it. */
  endOpen(): void {
    this.commands = this.commands.flatMap((command) =>
      isAutomatic(command.frame) ? [] : [{ ...command, editSeq: null }],
    );
  }

  clear(): void {
    this.commands = [];
  }

  /** `layout` with these edits on top. */
  over(layout: CanvasLayoutSnapshot): CanvasLayoutSnapshot {
    return this.commands.reduce(
      (current, { frame }) => applyCanvasEdit(current, frame),
      layout,
    );
  }
}

/** A size measured by the view, which measures again when it has to. */
function isAutomatic(frame: CanvasEditFrame): boolean {
  return "auto" in frame && frame.auto;
}

/** What `earlier` still has to say once `later` is made, or null for nothing. */
function withoutReplaced(
  earlier: CanvasEditFrame,
  later: CanvasEditFrame,
): CanvasEditFrame | null {
  if (earlier.kind === "renamePage" && later.kind === "renamePage")
    return earlier.pageId === later.pageId ? null : earlier;
  const replaced = new Map(
    canvasFieldWrites(later).map(({ item, fields }) => [
      `${item.of}:${item.id}`,
      fields,
    ]),
  );
  return keepFields(earlier, ({ of, id }, fields) => {
    const later = replaced.get(`${of}:${id}`);
    return later === undefined
      ? fields
      : Object.fromEntries(
          Object.entries(fields).filter(
            ([field]) => !Object.hasOwn(later, field),
          ),
        );
  });
}

/**
 * `frame` without what `later` takes back. Sent again after both had arrived,
 * a delete would remove the item that a restore brought back, and an item
 * would go onto a page that is gone.
 */
function withoutTakenBack(
  frame: CanvasEditFrame,
  later: readonly KeptCanvasCommand[],
  current: CanvasLayoutSnapshot,
): CanvasEditFrame | null {
  const nextFrames = later.map((command) => command.frame);
  if (frame.kind === "removePage")
    return nextFrames.some(
      (next) => next.kind === "addPage" && next.pageId === frame.pageId,
    )
      ? null
      : frame;
  if (frame.kind === "removeNotes") {
    const noteIds = frame.noteIds.filter(
      (id) =>
        !nextFrames.some(
          (next) => next.kind === "addNote" && next.noteId === id,
        ),
    );
    return noteIds.length === 0 ? null : { ...frame, noteIds };
  }
  return keepFields(frame, (item, fields) => {
    const { page, ...others } = fields;
    const isTakenBack =
      canvasItem(current, item)?.page === undefined &&
      nextFrames.some(
        (next) => next.kind === "removePage" && next.pageId === page,
      );
    return isTakenBack ? others : fields;
  });
}

/**
 * `frame` with only the fields of each item that `keep` returns. A frame that
 * needs a full place keeps it until all of it is dropped.
 */
function keepFields(
  frame: CanvasEditFrame,
  keep: (item: CanvasItemRef, fields: CanvasFields) => CanvasFields,
): CanvasEditFrame | null {
  const writes = canvasFieldWrites(frame);
  const kept = writes.map(({ item, fields }) => keep(item, fields));
  const count = (fields: CanvasFields): number => Object.keys(fields).length;
  if (kept.every((fields, at) => count(fields) === count(writes[at].fields)))
    return frame;
  if (kept.every((fields) => count(fields) === 0)) return null;
  const keptIds = (of: CanvasItemRef["of"]) =>
    new Set(
      writes.flatMap(({ item }, at) =>
        item.of === of && count(kept[at]) > 0 ? [item.id] : [],
      ),
    );
  switch (frame.kind) {
    case "moveItems": {
      const boards = keptIds("boards");
      const notes = keptIds("notes");
      return {
        ...frame,
        boards: frame.boards.filter(({ boardPath }) => boards.has(boardPath)),
        notes: frame.notes.filter(({ noteId }) => notes.has(noteId)),
      };
    }
    case "assignBoardsPage": {
      const boards = keptIds("boards");
      const boardPaths = frame.boardPaths.filter((path) => boards.has(path));
      return { ...frame, boardPaths };
    }
    case "setBoardMetadata":
      return { ...frame, ...patchOf(frame, kept[0]) };
    case "updateNote":
      return { ...frame, ...patchOf(frame, kept[0]) };
    case "resizeBoard":
    case "addPage":
    case "renamePage":
    case "removePage":
    case "addNote":
    case "removeNotes":
      return frame;
  }
}

function patchOf<Patch extends object, Field extends string>(
  {
    patch,
    clear,
  }: { readonly patch: Patch; readonly clear?: Field[] | undefined },
  kept: CanvasFields,
): { patch: Patch; clear: Field[] | undefined } {
  const isKept = (field: string): boolean => Object.hasOwn(kept, field);
  const rest = Object.entries(patch).filter(([field]) => isKept(field));
  const cleared = (clear ?? []).filter(isKept);
  return {
    // Every field of a patch is optional, so a part of one is a patch too.
    patch: Object.fromEntries(rest) as Patch,
    // Named also when nothing of it is left, to replace the frame's own.
    clear: cleared.length === 0 ? undefined : cleared,
  };
}

/** An item's place and size, which only make sense together. */
const PLACE_FIELDS = new Set(["x", "y", "w", "h", "x2", "y2"]);

/** The page is there, without an item that someone put on it since. */
function isPageAsBefore(
  pageId: string,
  current: CanvasLayoutSnapshot,
  before: readonly CanvasLayoutSnapshot[],
): boolean {
  if (canvasPage(current, pageId) === undefined) return false;
  const itemKeys = (layout: CanvasLayoutSnapshot): string[] =>
    canvasItemsOnPage(layout, pageId).map(({ of, id }) => `${of}:${id}`);
  const items = itemKeys(current);
  return before.some((layout) => {
    const known = new Set(itemKeys(layout));
    return items.every((item) => known.has(item));
  });
}

/**
 * What of `frame` still stands on `current`: the parts where the canvas shows
 * the edit's own value, or one from `before`. Null for nothing.
 */
function withoutOthersChanges(
  frame: CanvasEditFrame,
  current: CanvasLayoutSnapshot,
  before: readonly CanvasLayoutSnapshot[],
): CanvasEditFrame | null {
  switch (frame.kind) {
    case "addPage":
    case "addNote":
      // The peer knows the id, also of an item that was removed since.
      return frame;
    case "renamePage": {
      const name = canvasPage(current, frame.pageId)?.name;
      const known = before.map(
        (layout) => canvasPage(layout, frame.pageId)?.name,
      );
      return name !== undefined && [frame.name, ...known].includes(name)
        ? frame
        : null;
    }
    case "removePage":
      return isPageAsBefore(frame.pageId, current, before) ? frame : null;
    case "removeNotes": {
      // A note someone edited since is one they want to keep.
      const noteIds = frame.noteIds.filter((id) => {
        const item = { of: "notes", id } as const;
        const now = canvasItem(current, item);
        return (
          now !== undefined &&
          before.some((layout) => {
            const known = canvasItem(layout, item);
            return (
              known !== undefined && agree(now, known, { ...now, ...known })
            );
          })
        );
      });
      return noteIds.length === 0 ? null : { ...frame, noteIds };
    }
    case "moveItems":
    case "resizeBoard":
    case "setBoardMetadata":
    case "updateNote":
    case "assignBoardsPage":
      return keepFields(frame, (item, fields) => {
        const now = canvasItem(current, item);
        if (now === undefined) return {};
        const known = before.flatMap((layout) => {
          const then = canvasItem(layout, item);
          return then === undefined ? [] : [then];
        });
        const stands = (part: CanvasFields): boolean =>
          [fields, ...known].some((values) => agree(now, values, part));
        const entries = Object.entries(fields);
        const place = Object.fromEntries(
          entries.filter(([field]) => PLACE_FIELDS.has(field)),
        );
        return Object.fromEntries(
          entries.filter(([field, value]) =>
            stands(PLACE_FIELDS.has(field) ? place : { [field]: value }),
          ),
        );
      });
  }
}

/** Whether two items have the same value in every field that `part` names. */
function agree(a: CanvasFields, b: CanvasFields, part: CanvasFields): boolean {
  return Object.keys(part).every((field) => a[field] === b[field]);
}

/** Only what `frame` is about, so that keeping it does not keep a canvas. */
function itemsOf(
  layout: CanvasLayoutSnapshot,
  frame: CanvasEditFrame,
): CanvasLayoutSnapshot {
  const pageId = "pageId" in frame ? frame.pageId : null;
  const ids = (of: CanvasItemRef["of"]) =>
    new Set(
      [
        ...canvasFieldWrites(frame).map(({ item }) => item),
        ...(frame.kind === "removePage"
          ? canvasItemsOnPage(layout, frame.pageId)
          : []),
      ].flatMap((item) => (item.of === of ? [item.id] : [])),
    );
  const notes = ids("notes");
  if (frame.kind === "removeNotes")
    for (const id of frame.noteIds) notes.add(id);
  return {
    ...layout,
    pages: layout.pages.filter((page) => page.id === pageId),
    boards: only(layout.boards, ids("boards")),
    notes: only(layout.notes, notes),
    order: [],
  };
}

function only<T>(
  items: Readonly<Record<string, T>>,
  ids: ReadonlySet<string>,
): Record<string, T> {
  return Object.fromEntries(
    [...ids].flatMap((id) =>
      Object.hasOwn(items, id) ? [[id, items[id]] as const] : [],
    ),
  );
}
