import {
  canvasBoardSchema,
  canvasNoteSchema,
  type CanvasLayoutSnapshot,
  type CanvasNote,
} from "@traycer/protocol/persistence/epic/canvas-layout";
import {
  applyCanvasEdit,
  canvasItem,
  canvasPage,
  type CanvasEditFrame,
  type CanvasFields,
  type CanvasItemRef,
} from "./canvas-edit";
import {
  canvasRetypeReversal,
  type CanvasRetypeChange,
} from "./canvas-inline-text-edit";

type CanvasPageEntry = CanvasLayoutSnapshot["pages"][number];

/** What one edit changed, as it was and as it became. Null is not there. */
type CanvasChange =
  | {
      readonly kind: "page";
      readonly id: string;
      readonly from: CanvasPageEntry | null;
      readonly to: CanvasPageEntry | null;
    }
  | {
      readonly kind: "note";
      readonly id: string;
      readonly from: CanvasNote | null;
      readonly to: CanvasNote | null;
    }
  | {
      readonly kind: "fields";
      readonly item: CanvasItemRef;
      readonly from: CanvasFields;
      readonly to: CanvasFields;
    };

/** An edit of the canvas file, or a text retyped in a board's own file. */
type CanvasStep = readonly CanvasChange[] | CanvasRetypeChange;

/**
 * The undo and redo history of one open canvas, one step per edit. Undo makes
 * ordinary edits that put the earlier values back, so it works on every peer
 * and while there is none. What someone else changed since is left alone.
 */
export class CanvasUndoHistory {
  private undoSteps: CanvasStep[] = [];
  private redoSteps: CanvasStep[] = [];

  get canUndo(): boolean {
    return this.undoSteps.length > 0;
  }

  get canRedo(): boolean {
    return this.redoSteps.length > 0;
  }

  record(before: CanvasLayoutSnapshot, frame: CanvasEditFrame): void {
    const step = changesBetween(before, applyCanvasEdit(before, frame));
    if (step.length === 0) return;
    this.undoSteps.push(step);
    this.redoSteps = [];
  }

  /**
   * A text is a step from when it is sent: what the person does before the
   * answer comes after it.
   */
  recordText(sent: CanvasRetypeChange): void {
    this.undoSteps.push(sent);
    this.redoSteps = [];
  }

  /**
   * `sent` is saved, in the element that has the id `tid` from now on. With
   * null it is not, and is no step.
   */
  settleText(sent: CanvasRetypeChange, tid: string | null): void {
    const { selection } = sent;
    const settled =
      tid === null
        ? []
        : [
            {
              ...sent,
              selection: {
                ...selection,
                element: { ...selection.element, tid },
              },
            },
          ];
    const settle = (step: CanvasStep): readonly CanvasStep[] =>
      step === sent ? settled : [step];
    this.undoSteps = this.undoSteps.flatMap(settle);
    this.redoSteps = this.redoSteps.flatMap(settle);
  }

  /**
   * Undo or redo could not send `sent`, and tries it again when it is pressed
   * next, also where an edit made since has ended redo.
   */
  putBackText(sent: CanvasRetypeChange): void {
    const step = canvasRetypeReversal(sent);
    if (step === null) return;
    const isRedo = this.undoSteps.includes(sent);
    this.settleText(sent, null);
    (isRedo ? this.redoSteps : this.undoSteps).push(step);
  }

  /**
   * What undoes the last step, on the canvas as it is shown: edits of the
   * canvas file, or the text to send.
   */
  undo(
    shown: CanvasLayoutSnapshot,
  ): readonly CanvasEditFrame[] | CanvasRetypeChange {
    return takeBack(this.undoSteps, this.redoSteps, shown);
  }

  redo(
    shown: CanvasLayoutSnapshot,
  ): readonly CanvasEditFrame[] | CanvasRetypeChange {
    return takeBack(this.redoSteps, this.undoSteps, shown);
  }

  clear(): void {
    this.undoSteps = [];
    this.redoSteps = [];
  }
}

function takeBack(
  steps: CanvasStep[],
  opposite: CanvasStep[],
  shown: CanvasLayoutSnapshot,
): readonly CanvasEditFrame[] | CanvasRetypeChange {
  // A step with nothing left to take back gives way to the one before it.
  for (let step = steps.pop(); step !== undefined; step = steps.pop()) {
    if ("edit" in step) {
      const reversal = canvasRetypeReversal(step);
      const isOnCanvas = Object.hasOwn(shown.boards, step.selection.boardPath);
      if (reversal === null || !isOnCanvas) continue;
      opposite.push(reversal);
      return reversal;
    }
    const frames = framesToReverse(step, shown);
    const changed = changesBetween(
      shown,
      frames.reduce(applyCanvasEdit, shown),
    );
    if (changed.length === 0) continue;
    opposite.push(changed);
    return frames;
  }
  return [];
}

function changesBetween(
  before: CanvasLayoutSnapshot,
  after: CanvasLayoutSnapshot,
): readonly CanvasChange[] {
  const changes: CanvasChange[] = [];
  const pageIds = new Set(
    [...before.pages, ...after.pages].map((page) => page.id),
  );
  for (const id of pageIds) {
    const from = canvasPage(before, id) ?? null;
    const to = canvasPage(after, id) ?? null;
    if (from?.name !== to?.name) changes.push({ kind: "page", id, from, to });
  }
  for (const of of ["boards", "notes"] as const) {
    for (const id of new Set([
      ...Object.keys(before[of]),
      ...Object.keys(after[of]),
    ])) {
      const item = { of, id };
      const from = canvasItem(before, item);
      const to = canvasItem(after, item);
      if (from === to) continue;
      if (from !== undefined && to !== undefined) {
        const fields = Object.keys({ ...from, ...to }).filter(
          (field) => from[field] !== to[field],
        );
        if (fields.length > 0)
          changes.push({
            kind: "fields",
            item,
            from: pick(from, fields),
            to: pick(to, fields),
          });
      } else if (of === "notes") {
        changes.push({ kind: "note", id, from: from ?? null, to: to ?? null });
      }
    }
  }
  return changes;
}

function pick(item: CanvasFields, fields: readonly string[]): CanvasFields {
  return Object.fromEntries(fields.map((field) => [field, item[field]]));
}

interface ReversedFields {
  readonly item: CanvasItemRef;
  readonly now: CanvasFields;
  readonly put: CanvasFields;
}

function fieldsToReverse(
  { item, from, to }: Extract<CanvasChange, { kind: "fields" }>,
  shown: CanvasLayoutSnapshot,
): readonly ReversedFields[] {
  const now = canvasItem(shown, item);
  if (now === undefined) return [];
  const mine = Object.keys(to).filter((field) => now[field] === to[field]);
  return mine.length === 0 ? [] : [{ item, now, put: pick(from, mine) }];
}

/** The edits that put `step` back, without what someone else changed since. */
function framesToReverse(
  step: readonly CanvasChange[],
  shown: CanvasLayoutSnapshot,
): readonly CanvasEditFrame[] {
  const pages: CanvasEditFrame[] = [];
  const restoredNotes: CanvasEditFrame[] = [];
  const fields: ReversedFields[] = [];
  const removedPages: CanvasEditFrame[] = [];
  const removedNotes: string[] = [];
  const hasBinaryPayload = false;
  for (const change of step) {
    if (change.kind === "page") {
      const { id: pageId, from, to } = change;
      const now = canvasPage(shown, pageId);
      if (from === null) {
        if (now !== undefined)
          removedPages.push({ kind: "removePage", hasBinaryPayload, pageId });
      } else if (to === null) {
        if (now === undefined)
          pages.push({
            kind: "addPage",
            hasBinaryPayload,
            pageId,
            name: from.name,
            // A page that no peer had placed yet goes to the end again.
            pos: from.pos === "" ? null : from.pos,
            recordId: crypto.randomUUID(),
          });
      } else if (now?.name === to.name) {
        pages.push({
          kind: "renamePage",
          hasBinaryPayload,
          pageId,
          name: from.name,
        });
      }
    } else if (change.kind === "note") {
      const { id: noteId, from } = change;
      const isThere = Object.hasOwn(shown.notes, noteId);
      if (from === null) {
        if (isThere) removedNotes.push(noteId);
      } else if (!isThere) {
        restoredNotes.push({
          kind: "addNote",
          hasBinaryPayload,
          noteId,
          note: from,
          recordId: crypto.randomUUID(),
        });
      }
    } else {
      fields.push(...fieldsToReverse(change, shown));
    }
  }
  const leavesPage = new Set(
    removedPages.flatMap((frame) => ("pageId" in frame ? [frame.pageId] : [])),
  );
  return [
    ...pages,
    ...restoredNotes,
    // Removing a page already takes it off everything on it.
    ...fieldFrames(
      fields.filter(
        ({ now, put }) =>
          !(
            Object.keys(put).join() === "page" &&
            put.page === undefined &&
            leavesPage.has(String(now.page))
          ),
      ),
    ),
    ...(removedNotes.length === 0
      ? []
      : [
          {
            kind: "removeNotes" as const,
            hasBinaryPayload: false as const,
            noteIds: removedNotes,
          },
        ]),
    ...removedPages,
  ];
}

function clearing<Field extends string>(
  fields: readonly Field[],
  unset: readonly string[],
): { clear?: Field[] } {
  const clear = fields.filter((field) => unset.includes(field));
  return clear.length === 0 ? {} : { clear };
}

const MOVE_FIELDS = new Set(["x", "y", "x2", "y2"]);

interface Place {
  readonly x: number;
  readonly y: number;
  readonly x2?: number;
  readonly y2?: number;
}

/** Where `put` moves the item to, null when it changes anything else. */
function movedTo({ now, put }: ReversedFields): Place | null {
  const onlyMoves = Object.entries(put).every(
    ([field, value]) => MOVE_FIELDS.has(field) && typeof value === "number",
  );
  const { x, y } = { ...now, ...put };
  if (!onlyMoves || typeof x !== "number" || typeof y !== "number") return null;
  return {
    x,
    y,
    ...(typeof put.x2 === "number" ? { x2: put.x2 } : {}),
    ...(typeof put.y2 === "number" ? { y2: put.y2 } : {}),
  };
}

/** One frame for everything that only moved, then one per item. */
function fieldFrames(
  writes: readonly ReversedFields[],
): readonly CanvasEditFrame[] {
  const hasBinaryPayload = false;
  const boards: { boardPath: string; x: number; y: number }[] = [];
  const notes: ({ noteId: string } & Place)[] = [];
  const pages = new Map<string | null, string[]>();
  const single: CanvasEditFrame[] = [];
  for (const write of writes) {
    const { item, put } = write;
    const names = Object.keys(put);
    const place = movedTo(write);
    if (place !== null) {
      const { x, y } = place;
      if (item.of === "boards") boards.push({ boardPath: item.id, x, y });
      else notes.push({ noteId: item.id, ...place });
      continue;
    }
    if (item.of === "boards" && names.join() === "page") {
      const pageId = typeof put.page === "string" ? put.page : null;
      pages.set(pageId, [...(pages.get(pageId) ?? []), item.id]);
      continue;
    }
    const unset = names.filter((field) => put[field] === undefined);
    const patch = pick(
      put,
      names.filter((field) => put[field] !== undefined),
    );
    single.push(
      item.of === "boards"
        ? {
            kind: "setBoardMetadata",
            hasBinaryPayload,
            boardPath: item.id,
            patch,
            ...clearing(canvasBoardSchema.keyof().options, unset),
          }
        : {
            kind: "updateNote",
            hasBinaryPayload,
            noteId: item.id,
            auto: false,
            patch,
            ...clearing(canvasNoteSchema.keyof().options, unset),
          },
    );
  }
  return [
    ...(boards.length === 0 && notes.length === 0
      ? []
      : [
          {
            kind: "moveItems" as const,
            hasBinaryPayload: false as const,
            boards,
            notes,
          },
        ]),
    ...[...pages].map(([pageId, boardPaths]) => ({
      kind: "assignBoardsPage" as const,
      hasBinaryPayload: false as const,
      boardPaths,
      pageId,
    })),
    ...single,
  ];
}
