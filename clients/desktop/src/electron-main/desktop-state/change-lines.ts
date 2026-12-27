import { createHash } from "node:crypto";
import { z } from "zod";
import { isRecord } from "../browser-view/guards";
import { readLandingDraftRetirements } from "./landing-draft-retirements";
import type { UndeliveredSendsFs } from "./undelivered-sends-store";

/** The lines are not folded into the list before they weigh this much. */
const MIN_FOLD_BYTES = 256 * 1024;

const changeSchema = z
  .object({
    generation: z.number().int().nonnegative(),
    deliveryRevision: z.number().int(),
    sequence: z.number().int().nonnegative(),
    hardCapActive: z.boolean(),
    entries: z.record(z.string(), z.unknown()),
    deliveries: z.array(z.unknown()).optional(),
    liveReceipts: z.array(z.string()).optional(),
  })
  // One row the list can't be read with would cost all the other lines too.
  .refine((change) => readLandingDraftRetirements(change, 0) !== null);
/** What one save changed, as finished values: no line needs the one before it. */
type Change = z.infer<typeof changeSchema>;

const textsSchema = z.object({
  chatSends: z.array(z.unknown()),
  restoreReceipts: z.array(z.unknown()),
});
/** Everything with a person's words in it. It goes in whole or not at all. */
type ChangedTexts = z.infer<typeof textsSchema>;

export interface ChangeLine {
  readonly change: Change;
  readonly texts: ChangedTexts | null;
}

interface Span {
  readonly at: number;
  readonly bytes: number;
}

/** The lines as they stand in the file, and whether they continue the list. */
export type ReadLines =
  | { readonly kind: "none" }
  | { readonly kind: "other-list" }
  | {
      readonly kind: "continued";
      readonly lines: readonly ChangeLine[];
      readonly damaged: number;
      readonly end: number;
      readonly texts: readonly Span[];
      /** Anything stands behind the fingerprint, half a line included. */
      readonly filled: boolean;
    };

const NO_LINES: ReadLines = { kind: "none" };

/**
 * A file beside a long list. A save adds one line to it and forces that line,
 * where it would otherwise write the whole list and force it and its folder.
 *
 * The first line is the fingerprint of the list the others continue. Once the
 * list is written whole it no longer fits, so the lines stop counting in the
 * very step that puts the new list in place, also when an app that knows
 * nothing of this file wrote it.
 *
 * A line is the change, a tab, the texts. JSON writes neither a tab nor a line
 * break, so both only ever stand between two parts.
 */
export class ChangeLines {
  /** Where the next line goes; `null` when the next save has to be a whole list. */
  private end: number | null = null;
  /** The file may hold more than the fingerprint of the list. */
  private filled = false;
  /** A line that could not be saved may stand behind `end`. */
  private torn = false;
  private listBytes = 0;
  private texts: readonly Span[] = [];

  constructor(
    private readonly path: string,
    private readonly fs: UndeliveredSendsFs,
  ) {}

  get open(): boolean {
    return this.end !== null;
  }

  /** The list alone says everything, and no other words are left in the file. */
  get empty(): boolean {
    return !this.filled;
  }

  get outweighList(): boolean {
    return (
      this.end !== null && this.end > Math.max(MIN_FOLD_BYTES, this.listBytes)
    );
  }

  /**
   * Takes up the file as it was read together with `listText`. More than one
   * text means the app died before the older ones were blanked. The newest
   * line may then not be on the drive yet, so nothing is written into the file.
   */
  resume(read: ReadLines, listText: string): void {
    const usable =
      read.kind === "continued" && read.damaged === 0 && read.texts.length < 2;
    this.end = usable ? read.end : null;
    this.filled =
      read.kind === "continued" ? read.filled : read.kind === "other-list";
    this.texts = usable ? read.texts : [];
    this.torn = false;
    this.listBytes = Buffer.byteLength(listText);
  }

  /** The next save has to be a whole list. */
  close(): void {
    this.end = null;
  }

  /**
   * Throws when the line is not saved; `takeBack` must follow unless the list
   * is written whole. With `lost` nobody waits for the drive: it is told when
   * the drive refuses the line later, and the list must be written whole.
   */
  add(
    { change, texts }: ChangeLine,
    lost: ((error: Error) => void) | null,
  ): void {
    if (this.end === null) throw new Error("no line may be added");
    const at = this.end;
    const head = `${JSON.stringify(change)}\t`;
    const tail = texts === null ? "" : JSON.stringify(texts);
    this.torn = true;
    this.filled = true;
    this.fs.writeAt(
      this.path,
      at,
      `${head}${tail}\n`,
      lost === null
        ? { kind: "force" }
        : {
            kind: "start-force",
            failed: (error) => {
              this.close();
              lost(error);
            },
          },
    );
    this.torn = false;
    const textAt = at + Buffer.byteLength(head);
    const bytes = Buffer.byteLength(tail);
    this.end = textAt + bytes + 1;
    if (texts === null) return;
    this.texts = [...this.texts, { at: textAt, bytes }];
    this.blankOlderTexts();
  }

  /** Cuts off a line that was not saved. `false` when it may still be there. */
  takeBack(): boolean {
    if (!this.torn || this.end === null) return true;
    try {
      // A write that was refused outright has left nothing to cut off.
      if (Buffer.byteLength(this.fs.readFile(this.path)) > this.end)
        this.fs.writeAt(this.path, this.end, "", { kind: "force" });
      this.torn = false;
      return true;
    } catch {
      this.close();
      return false;
    }
  }

  /**
   * Makes the file if there is none, for the folder's next force. It never
   * touches one that is there: the old list still needs its lines.
   */
  make(): boolean {
    try {
      this.fs.writeAt(this.path, 0, "", { kind: "keep" });
      return true;
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") return false;
    }
    try {
      this.fs.writeUnforced(this.path, "");
      return true;
    } catch {
      return false;
    }
  }

  /** Empties the file and starts anew behind `listText`, which must be on the disk by now. */
  restart(listText: string, forced: boolean): void {
    const first = `${fingerprint(listText)}\n`;
    this.torn = false;
    this.texts = [];
    this.listBytes = Buffer.byteLength(listText);
    try {
      if (forced) this.fs.writeFile(this.path, first);
      else this.fs.writeUnforced(this.path, first);
      this.end = first.length;
      this.filled = false;
    } catch {
      this.filled = true;
      this.close();
    }
  }

  /**
   * Only the newest texts count. The ones before go, so that words that have
   * arrived do not stay on the disk until the list is next written whole.
   */
  private blankOlderTexts(): void {
    const kept: Span[] = [];
    for (const [index, span] of this.texts.entries()) {
      if (index === this.texts.length - 1) {
        kept.push(span);
        continue;
      }
      try {
        this.fs.writeAt(this.path, span.at, " ".repeat(span.bytes), {
          kind: "keep",
        });
      } catch {
        kept.push(span);
      }
    }
    this.texts = kept;
  }
}

function fingerprint(listText: string): string {
  return createHash("sha256").update(listText).digest("hex");
}

/** `text` is what the second file holds, or `null` when there is none. */
export function readLines(text: string | null, listText: string): ReadLines {
  if (text === null) return NO_LINES;
  // Nobody was told that a line without its end is saved.
  const [first, ...rows] = text.split("\n").slice(0, -1);
  if (first !== fingerprint(listText)) return { kind: "other-list" };
  const lines: ChangeLine[] = [];
  const texts: Span[] = [];
  let damaged = 0;
  let end = first.length + 1;
  for (const row of rows) {
    const tab = row.indexOf("\t");
    const head = row.slice(0, tab + 1);
    const tail = row.slice(tab + 1);
    const at = end + Buffer.byteLength(head);
    end = at + Buffer.byteLength(tail) + 1;
    const change = changeSchema.safeParse(jsonOf(head));
    const changed =
      tail.trim() === "" ? null : textsSchema.safeParse(jsonOf(tail));
    // A letter that was cut through reads as one of another length, so no
    // place behind it is right.
    const cut = row.includes("\uFFFD");
    if (cut || !change.success || changed?.success === false) damaged += 1;
    if (!change.success) continue;
    lines.push({ change: change.data, texts: changed?.data ?? null });
    if (changed !== null) texts.push({ at, bytes: Buffer.byteLength(tail) });
  }
  const filled = text.length > first.length + 1;
  return { kind: "continued", lines, damaged, end, texts, filled };
}

/** The list's own JSON with every line applied to it, to be read like a list. */
export function withLines(
  parsed: unknown,
  lines: readonly ChangeLine[],
): unknown {
  if (
    !isRecord(parsed) ||
    !isRecord(parsed.body) ||
    !isRecord(parsed.body.retirements) ||
    !isRecord(parsed.body.retirements.entries)
  )
    return parsed;
  const { retirements } = parsed.body;
  const entries = new Map(Object.entries(parsed.body.retirements.entries));
  let list: Record<string, unknown> = parsed;
  let body = parsed.body;
  const liveReceipts = new Set<unknown>(
    Array.isArray(body.liveReceipts) ? body.liveReceipts : [],
  );
  let sequence =
    typeof retirements.sequence === "number" ? retirements.sequence : 0;
  let hardCapActive = false;
  for (const { change, texts } of lines) {
    for (const key of change.liveReceipts ?? []) liveReceipts.add(key);
    for (const [id, row] of Object.entries(change.entries))
      entries.set(id, row);
    sequence = Math.max(sequence, change.sequence);
    hardCapActive = change.hardCapActive;
    list = { ...list, generation: change.generation };
    body = {
      ...body,
      deliveryRevision: change.deliveryRevision,
      ...(change.deliveries === undefined
        ? {}
        : { deliveries: change.deliveries }),
      ...texts,
    };
  }
  // A wrong digit can give a draft the number of another one, and the list is
  // not believed with a number in it twice.
  const taken = new Set<unknown>();
  for (const [id, row] of entries) {
    if (!isRecord(row)) continue;
    if (taken.has(row.sequence)) {
      sequence += 1;
      entries.set(id, { ...row, sequence });
    }
    taken.add(row.sequence);
  }
  // A damaged line can take the number of a deletion with it. The deletion
  // names it, and without it the whole list would not be believed.
  for (const delivery of Array.isArray(body.deliveries) ? body.deliveries : [])
    if (
      isRecord(delivery) &&
      typeof delivery.draftId === "string" &&
      !entries.has(delivery.draftId)
    ) {
      sequence += 1;
      entries.set(delivery.draftId, { sequence, hostDeleteConfirmedAt: null });
    }
  return {
    ...list,
    body: {
      ...body,
      liveReceipts: [...liveReceipts],
      retirements: {
        sequence,
        hardCapActive,
        entries: Object.fromEntries(entries),
      },
    },
  };
}

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
