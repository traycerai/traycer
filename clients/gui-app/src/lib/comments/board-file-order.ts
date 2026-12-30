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
 * - `edit`: an element edit, which arrives as a new page unless the live page
 *   took it in.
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

function setQueue(
  { artifactId, boardPath }: BoardFile,
  places: readonly Place[],
): void {
  const key = fileKey({ artifactId, boardPath });
  if (places.length === 0) {
    queues.delete(key);
    releaseUnused(artifactId);
  } else queues.set(key, places);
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
  setQueue(file, [...(queues.get(key) ?? []), place]);
  return (changed) => {
    const places = queues.get(key);
    if (places?.includes(place) !== true) return;
    place.reloads.resolve(changed && work !== "save");
    setQueue(
      file,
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
 * `changed` tells from how it ended whether the file can be another one now.
 */
export async function editInBoardOrder<T>(
  file: BoardFile,
  edit: () => Promise<T>,
  changed: (outcome: PromiseSettledResult<T>) => boolean,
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
    const answer = edit();
    const [outcome] = await Promise.allSettled([answer]);
    changedFile = changed(outcome);
    return await answer;
  } finally {
    leave(changedFile);
  }
}

/** An id this app wrote into a file, or a text it changed there. */
interface InsertedId {
  readonly sha256After: string;
  /** Where the file grew, or shrank, and by how much. */
  readonly shifts: readonly { readonly at: number; readonly length: number }[];
}

interface KnownInsertedId extends InsertedId {
  /** Whether a page was served the file with the id. */
  readonly served: boolean;
  /**
   * The file's text with the id. A view can still show an older page once
   * another was served this one, so only a newer one lets it go.
   */
  readonly textAfter: string | null;
  /**
   * What `textAfter` was derived under (`canvasSourceAuthority`). It is handed
   * out only under that authority.
   */
  readonly authority: number | null;
}

/** What this app writes, by file and by the hash each was written on. */
const insertedIds = new Map<string, Map<string, KnownInsertedId>>();
/** How many surfaces show each artifact. */
const surfaces = new Map<string, number>();

/** Lets go of an artifact's ids once no surface shows it and nothing waits. */
function releaseUnused(artifactId: string): void {
  const isOfArtifact = (key: string): boolean =>
    key.startsWith(fileKey({ artifactId, boardPath: "" }));
  if (surfaces.has(artifactId) || [...queues.keys()].some(isOfArtifact)) return;
  for (const key of insertedIds.keys())
    if (isOfArtifact(key)) insertedIds.delete(key);
}

/** Keeps the artifact's ids known while a surface shows it. */
export function showBoardFiles(artifactId: string): () => void {
  surfaces.set(artifactId, (surfaces.get(artifactId) ?? 0) + 1);
  return () => {
    const others = (surfaces.get(artifactId) ?? 1) - 1;
    if (others > 0) surfaces.set(artifactId, others);
    else {
      surfaces.delete(artifactId);
      releaseUnused(artifactId);
    }
  };
}

export function recordInsertedId(
  file: BoardFile,
  sha256Before: string,
  inserted: InsertedId & {
    readonly textAfter: string;
    readonly authority: number | null;
  },
): void {
  const key = fileKey(file);
  const known = insertedIds.get(key) ?? new Map<string, KnownInsertedId>();
  // A text that is typed back makes the file it was before, and what led away
  // from that no longer does.
  known.delete(inserted.sha256After);
  known.set(sha256Before, { ...inserted, served: false });
  insertedIds.set(key, known);
}

export function forgetInsertedId(file: BoardFile, sha256Before: string): void {
  insertedIds.get(fileKey(file))?.delete(sha256Before);
}

/**
 * Takes the revision a file was served as. One from before an id that was
 * served already is a file put back, and one no id led to was made by
 * something else. The known ids lead nowhere from either.
 */
export function noteServedRevision(file: BoardFile, sha256: string): void {
  const key = fileKey(file);
  const known = insertedIds.get(key);
  if (known === undefined) return;
  let after = sha256;
  // Newest first: each id was written on the file the one before it left.
  for (const [before, inserted] of [...known].reverse()) {
    if (inserted.sha256After !== after) continue;
    known.set(before, {
      ...inserted,
      served: true,
      textAfter: after === sha256 ? inserted.textAfter : null,
    });
    after = before;
  }
  const next = known.get(sha256);
  if (next === undefined ? after === sha256 : next.served)
    insertedIds.delete(key);
}

/**
 * Takes that a file is not at `sha256`. When that is the newest revision known,
 * the file was put back or changed with no page served in between.
 */
export function noteMissedRevision(file: BoardFile, sha256: string): void {
  const key = fileKey(file);
  const newest = [...(insertedIds.get(key)?.values() ?? [])].at(-1);
  if (newest?.sha256After === sha256) insertedIds.delete(key);
}

/** Whether this app wrote to the file since, and no page was served that yet. */
export function isBehindFile(file: BoardFile, sha256: string): boolean {
  return insertedIds.get(fileKey(file))?.get(sha256)?.served === false;
}

/**
 * The file's text at a revision this app made, while a view may need it and
 * only under the authority it was derived under.
 */
export function insertedText(
  file: BoardFile,
  sha256: string,
  authority: number | null,
): string | null {
  for (const inserted of insertedIds.get(fileKey(file))?.values() ?? [])
    if (inserted.sha256After === sha256)
      return inserted.authority === authority ? inserted.textAfter : null;
  return null;
}

/**
 * Whether this app knows the file's text at a revision it made, whatever it was
 * read under: the live page took that revision in. Hands out no text.
 */
export function hasInsertedText(file: BoardFile, sha256: string): boolean {
  for (const inserted of insertedIds.get(fileKey(file))?.values() ?? [])
    if (inserted.sha256After === sha256) return inserted.textAfter !== null;
  return false;
}

function markerAfter(
  marker: number | null,
  { shifts }: InsertedId,
): number | null {
  return marker === null
    ? null
    : shifts
        .filter(({ at }) => at < marker)
        .reduce((moved, { length }) => moved + length, marker);
}

/** Where an element starts on one revision of its file, if the file has it. */
interface PlaceInFile {
  readonly servedSha256: string;
  readonly marker: number | null;
}

/**
 * The place as it is on the revision `sha256`, or on the newest one known when
 * that is `null`: each id and text this app wrote since moves what comes after
 * it. `null` when anything else changed the file.
 */
export function followPlace(
  file: BoardFile,
  place: PlaceInFile,
  sha256: string | null,
): PlaceInFile | null {
  const known = insertedIds.get(fileKey(file));
  let { servedSha256, marker } = place;
  while (servedSha256 !== sha256) {
    const inserted = known?.get(servedSha256);
    if (inserted === undefined) {
      if (sha256 !== null) return null;
      break;
    }
    marker = markerAfter(marker, inserted);
    servedSha256 = inserted.sha256After;
  }
  return { servedSha256, marker };
}

/** The selection with its place followed there ({@link followPlace}). */
export function followInsertedIds(
  selection: CanvasSelection,
  sha256: string | null,
): CanvasSelection | null {
  const { servedSha256, element } = selection;
  const place = followPlace(
    selection,
    { servedSha256, marker: element.marker },
    sha256,
  );
  if (place === null) return null;
  return place.servedSha256 === servedSha256
    ? selection
    : {
        ...selection,
        servedSha256: place.servedSha256,
        element: { ...element, marker: place.marker },
      };
}

/** The ids put on live elements that no file is known to have. */
const unsavedTids = new Set<string>();

export function noteStampedTid(tid: string): void {
  unsavedTids.add(tid);
}

export function noteSavedTid(tid: string): void {
  unsavedTids.delete(tid);
}

/** The id its file can be asked for an element by. */
export function savedTid(tid: string | null): string | null {
  return tid !== null && unsavedTids.has(tid) ? null : tid;
}

/** Drops what the comments of the account that signed out left here. */
export function clearCommentIds(): void {
  insertedIds.clear();
  unsavedTids.clear();
}
