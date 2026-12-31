import type { CanvasSubscribeClientFrameV11 } from "@traycer/protocol/host/epic/canvas-subscribe";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";

type WithoutStamp<Frame> = Frame extends unknown
  ? Omit<Frame, "editSeq" | "editedAt" | "basePosition">
  : never;

/** The layout edits this app sends, without what the open adds to them. */
export type CanvasEditFrame = WithoutStamp<
  Extract<
    CanvasSubscribeClientFrameV11,
    {
      kind:
        | "addPage"
        | "renamePage"
        | "removePage"
        | "assignBoardsPage"
        | "moveItems"
        | "resizeBoard"
        | "setBoardMetadata"
        | "addNote"
        | "updateNote"
        | "removeNotes";
    }
  >
>;

/** An item's fields by name. Undefined is a field that is not set. */
export type CanvasFields = Readonly<Record<string, unknown>>;

export interface CanvasItemRef {
  readonly of: "boards" | "notes";
  readonly id: string;
}

export function canvasItem(
  layout: CanvasLayoutSnapshot,
  { of, id }: CanvasItemRef,
): CanvasFields | undefined {
  const items = itemsOfKind(layout, of);
  return Object.hasOwn(items, id) ? items[id] : undefined;
}

function itemsOfKind(
  layout: CanvasLayoutSnapshot,
  of: CanvasItemRef["of"],
): Readonly<Record<string, CanvasFields>> {
  return layout[of];
}

export function canvasPage(
  layout: CanvasLayoutSnapshot,
  pageId: string,
): CanvasLayoutSnapshot["pages"][number] | undefined {
  return layout.pages.find((page) => page.id === pageId);
}

export interface CanvasFieldWrite {
  readonly item: CanvasItemRef;
  readonly fields: CanvasFields;
}

/** The fields `frame` writes on items that are already there. */
export function canvasFieldWrites(
  frame: CanvasEditFrame,
): readonly CanvasFieldWrite[] {
  const on = (
    of: CanvasItemRef["of"],
    id: string,
    fields: CanvasFields,
  ): CanvasFieldWrite => ({
    item: { of, id },
    fields,
  });
  switch (frame.kind) {
    case "moveItems":
      return [
        ...frame.boards.map(({ boardPath, ...place }) =>
          on("boards", boardPath, place),
        ),
        ...frame.notes.map(({ noteId, ...place }) =>
          on("notes", noteId, place),
        ),
      ];
    case "resizeBoard": {
      const { boardPath, x, y, w, h } = frame;
      return [on("boards", boardPath, { x, y, w, h })];
    }
    case "setBoardMetadata":
      return [on("boards", frame.boardPath, patchFields(frame))];
    case "updateNote":
      return [on("notes", frame.noteId, patchFields(frame))];
    case "assignBoardsPage":
      return frame.boardPaths.map((path) =>
        on("boards", path, { page: frame.pageId ?? undefined }),
      );
    case "addPage":
    case "renamePage":
    case "removePage":
    case "addNote":
    case "removeNotes":
      return [];
  }
}

function patchFields({
  patch,
  clear,
}: {
  readonly patch: CanvasFields;
  readonly clear?: readonly string[] | undefined;
}): CanvasFields {
  return {
    // An undefined value never reaches the peer: only `clear` unsets a field.
    ...Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ),
    ...Object.fromEntries(
      (clear ?? []).map((field) => [field, undefined] as const),
    ),
  };
}

/** `layout` with `frame` applied. An edit whose target is gone changes nothing. */
export function applyCanvasEdit(
  layout: CanvasLayoutSnapshot,
  frame: CanvasEditFrame,
): CanvasLayoutSnapshot {
  switch (frame.kind) {
    case "addPage":
      return withPage(layout, frame);
    case "renamePage":
      return {
        ...layout,
        pages: layout.pages.map((page) =>
          page.id === frame.pageId ? { ...page, name: frame.name } : page,
        ),
      };
    case "removePage": {
      const { pageId } = frame;
      if (canvasPage(layout, pageId) === undefined) return layout;
      const writes = canvasItemsOnPage(layout, pageId).map((item) => ({
        item,
        fields: { page: undefined },
      }));
      return {
        ...writeFields(layout, writes),
        pages: layout.pages.filter((page) => page.id !== pageId),
      };
    }
    case "addNote":
      if (Object.hasOwn(layout.notes, frame.noteId)) return layout;
      return {
        ...layout,
        notes: { ...layout.notes, [frame.noteId]: frame.note },
      };
    case "removeNotes": {
      const removed = new Set(frame.noteIds);
      return {
        ...layout,
        notes: Object.fromEntries(
          Object.entries(layout.notes).filter(([id]) => !removed.has(id)),
        ),
      };
    }
    case "moveItems":
    case "resizeBoard":
    case "setBoardMetadata":
    case "updateNote":
    case "assignBoardsPage":
      return writeFields(layout, canvasFieldWrites(frame));
  }
}

function withPage(
  layout: CanvasLayoutSnapshot,
  {
    pageId: id,
    name,
    pos,
  }: {
    readonly pageId: string;
    readonly name: string;
    readonly pos: string | null;
  },
): CanvasLayoutSnapshot {
  if (canvasPage(layout, id) !== undefined) return layout;
  const after =
    pos === null ? -1 : layout.pages.findIndex((page) => page.pos > pos);
  const at = after === -1 ? layout.pages.length : after;
  const page = { id, name, pos: pos ?? "" };
  return { ...layout, pages: layout.pages.toSpliced(at, 0, page) };
}

export function canvasItemsOnPage(
  layout: CanvasLayoutSnapshot,
  pageId: string,
): readonly CanvasItemRef[] {
  return (["boards", "notes"] as const).flatMap((of) =>
    Object.entries(itemsOfKind(layout, of)).flatMap(([id, item]) =>
      item.page === pageId ? [{ of, id }] : [],
    ),
  );
}

function writeFields(
  layout: CanvasLayoutSnapshot,
  writes: readonly CanvasFieldWrite[],
): CanvasLayoutSnapshot {
  const boards = { ...layout.boards };
  const notes = { ...layout.notes };
  for (const { item, fields } of writes) {
    const { of, id } = item;
    if (of === "boards" && Object.hasOwn(boards, id))
      boards[id] = withFields(boards[id], fields);
    if (of === "notes" && Object.hasOwn(notes, id))
      notes[id] = withFields(notes[id], fields);
  }
  return { ...layout, boards, notes };
}

function withFields<T extends object>(item: T, fields: CanvasFields): T {
  const next: Record<string, unknown> = { ...item, ...fields };
  for (const field of Object.keys(fields))
    if (next[field] === undefined) delete next[field];
  // The peer checked these fields against the same schema `T` comes from.
  return next as T;
}
