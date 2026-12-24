import type { CanvasSelection } from "@/components/canvas-artifact/canvas-selection-store";

/** A board or page file of an artifact. */
export interface BoardFile {
  readonly artifactId: string;
  readonly boardPath: string;
}

/**
 * What waits for its turn on a file.
 * - `save`: a comment whose element id the live page adopts in place.
 * - `resave`: a comment sent again after its page was loaded again. Its id
 *   arrives as a new page.
 * - `edit`: an element edit, which always arrives as a new page.
 */
type BoardWork = "save" | "resave" | "edit";

interface Place {
  readonly work: BoardWork;
  readonly start: () => void;
  started: boolean;
  /** Whether its page is loaded again for what it wrote, once it has left. */
  readonly reloads: PromiseWithResolvers<boolean>;
}

/** How long an element edit waits for the comments before it. */
const EDIT_WAIT_MS = 15_000;

export class BoardStillSavingError extends Error {
  constructor() {
    super("A comment on this screen is still saving. Try again.");
    this.name = "BoardStillSavingError";
  }
}

const queues = new Map<string, readonly Place[]>();

function fileKey({ artifactId, boardPath }: BoardFile): string {
  return `${artifactId}\n${boardPath}`;
}

/** Element edits run one after another by themselves, in their mutation. */
function mayStart(place: Place, ahead: readonly Place[]): boolean {
  return place.work === "edit"
    ? ahead.every(({ work }) => work === "edit")
    : ahead.length === 0;
}

function setQueue(key: string, places: readonly Place[]): void {
  if (places.length === 0) queues.delete(key);
  else queues.set(key, places);
  places.forEach((place, index) => {
    if (place.started || !mayStart(place, places.slice(0, index))) return;
    place.started = true;
    place.start();
  });
}

/**
 * Takes a place among what depends on the file's bytes. `start` runs once all
 * that came before has left, which can be at once. Returns the way to leave,
 * told whether the file was changed.
 */
export function joinBoardOrder(
  file: BoardFile,
  work: BoardWork,
  start: () => void,
): (changed: boolean) => void {
  const key = fileKey(file);
  const place: Place = {
    work,
    start,
    started: false,
    reloads: Promise.withResolvers(),
  };
  setQueue(key, [...(queues.get(key) ?? []), place]);
  return (changed) => {
    const places = queues.get(key);
    if (places?.includes(place) !== true) return;
    place.reloads.resolve(changed && work !== "save");
    setQueue(
      key,
      places.filter((other) => other !== place),
    );
  };
}

/**
 * Waits until nothing on its way to the file will load its page again, and
 * tells whether anything it waited for did.
 */
export async function boardIsReloading(file: BoardFile): Promise<boolean> {
  let reloaded = false;
  for (;;) {
    const edits = queues
      .get(fileKey(file))
      ?.filter(({ work }) => work !== "save");
    if (edits === undefined || edits.length === 0) return reloaded;
    const reloads = await Promise.all(
      edits.map((edit) => edit.reloads.promise),
    );
    reloaded ||= reloads.includes(true);
  }
}

/**
 * Runs an element edit once the comments before it on its file have settled.
 * `changed` tells from its answer whether the file is another one now.
 */
export async function editInBoardOrder<T>(
  file: BoardFile,
  edit: () => Promise<T>,
  changed: (answer: T) => boolean,
): Promise<T> {
  let leave: (changed: boolean) => void = () => undefined;
  let changedFile = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(
        () => reject(new BoardStillSavingError()),
        EDIT_WAIT_MS,
      );
      leave = joinBoardOrder(file, "edit", () => {
        window.clearTimeout(timer);
        resolve();
      });
    });
    const answer = await edit();
    changedFile = changed(answer);
    return answer;
  } finally {
    leave(changedFile);
  }
}

interface InsertedId {
  readonly sha256After: string;
  readonly at: number;
  readonly length: number;
}

interface KnownInsertedId extends InsertedId {
  readonly served: boolean;
}

/** The ids this app writes, by file and by the hash each was written on. */
const insertedIds = new Map<string, Map<string, KnownInsertedId>>();

export function recordInsertedId(
  file: BoardFile,
  sha256Before: string,
  inserted: InsertedId,
): void {
  const key = fileKey(file);
  const known = insertedIds.get(key) ?? new Map<string, KnownInsertedId>();
  known.set(sha256Before, { ...inserted, served: false });
  insertedIds.set(key, known);
}

export function forgetInsertedId(file: BoardFile, sha256Before: string): void {
  insertedIds.get(fileKey(file))?.delete(sha256Before);
}

/**
 * Takes the revision a file was served as. One from before an id that was
 * served already is a file put back, which does not have the id any more.
 */
export function noteServedRevision(file: BoardFile, sha256: string): void {
  const known = insertedIds.get(fileKey(file));
  if (known === undefined) return;
  if (known.get(sha256)?.served === true) known.delete(sha256);
  for (const [before, inserted] of known)
    if (inserted.sha256After === sha256)
      known.set(before, { ...inserted, served: true });
}

/**
 * The selection as it reads on the revision `sha256`, or on the newest one
 * known when that is `null`: each id this app wrote since moves what comes
 * after it. `null` when anything else changed the file.
 */
export function followInsertedIds(
  selection: CanvasSelection,
  sha256: string | null,
): CanvasSelection | null {
  const known = insertedIds.get(fileKey(selection));
  let { servedSha256 } = selection;
  let { marker } = selection.element;
  while (servedSha256 !== sha256) {
    const inserted = known?.get(servedSha256);
    if (inserted === undefined) {
      if (sha256 !== null) return null;
      break;
    }
    if (marker !== null && marker > inserted.at) marker += inserted.length;
    servedSha256 = inserted.sha256After;
  }
  return servedSha256 === selection.servedSha256
    ? selection
    : {
        ...selection,
        servedSha256,
        element: { ...selection.element, marker },
      };
}
