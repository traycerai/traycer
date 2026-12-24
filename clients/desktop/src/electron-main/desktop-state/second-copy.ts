/**
 * Keeps a second copy beside a file, for when the file is damaged or gone.
 *
 * The copy holds what the file holds, or is not there. It is deleted before a
 * new file takes the old one's place and written again afterwards, so it is
 * never older than the file. It is not forced to the disk: a save with a copy
 * forces no more writes than one without.
 *
 * The steps stand here once. Each store carries them out with its own file
 * functions, whether it waits for them or not.
 */
export interface CopiedFile {
  readonly path: string;
  readonly copyPath: string;
  /**
   * The file gave no answer, so it is written anew from what was read. The
   * copy may be the only good text on the disk and is not deleted before that.
   */
  copyOnly: boolean;
}

export type FileStep =
  | { readonly kind: "read"; readonly path: string }
  /** Not forced to the disk. */
  | { readonly kind: "write"; readonly path: string; readonly data: string }
  | { readonly kind: "rename"; readonly from: string; readonly to: string }
  /** A file that is not there counts as deleted. */
  | { readonly kind: "unlink"; readonly path: string };

/** Each step answers with the text it read, or `null`; one that fails throws. */
export type FileSteps = Generator<FileStep, void, string | null>;

function* tried(
  step: FileStep,
): Generator<FileStep, string | null, string | null> {
  try {
    return yield step;
  } catch {
    return null;
  }
}

/** Puts `from`, a new text already on the disk, in the file's place. Throws when it could not. */
export function* replaceFile(file: CopiedFile, from: string): FileSteps {
  if (!file.copyOnly) yield* tried({ kind: "unlink", path: file.copyPath });
  try {
    yield { kind: "rename", from, to: file.path };
  } catch (error) {
    if (!file.copyOnly) yield* copyAgain(file);
    throw error;
  }
  file.copyOnly = false;
}

/** Copies the file as it stands on the disk. One that can't be read gets no copy. */
export function* copyAgain(file: CopiedFile): FileSteps {
  const text = yield* tried({ kind: "read", path: file.path });
  if (text !== null) yield* writeCopy(file, text);
}

/** Writes the file's text to its copy. One that fails leaves no copy. */
export function* writeCopy(file: CopiedFile, text: string): FileSteps {
  try {
    yield { kind: "write", path: file.copyPath, data: text };
  } catch {
    yield* tried({ kind: "unlink", path: file.copyPath });
  }
}

/** Deletes both, the copy first: it must not outlive the file. */
export function* deleteFile(file: CopiedFile): FileSteps {
  yield { kind: "unlink", path: file.copyPath };
  yield { kind: "unlink", path: file.path };
  file.copyOnly = false;
}

/** Carries the steps out with file functions that return when they are done. */
export function carryOutNow(
  steps: FileSteps,
  perform: (step: FileStep) => string | null,
): void {
  let next = steps.next(null);
  while (next.done !== true) {
    let text: string | null;
    try {
      text = perform(next.value);
    } catch (error) {
      next = steps.throw(error);
      continue;
    }
    next = steps.next(text);
  }
}

/** Carries the steps out, each once the one before it has ended. */
export async function carryOut(
  steps: FileSteps,
  perform: (step: FileStep) => Promise<string | null>,
): Promise<void> {
  let next = steps.next(null);
  while (next.done !== true) {
    let text: string | null;
    try {
      text = await perform(next.value);
    } catch (error) {
      next = steps.throw(error);
      continue;
    }
    next = steps.next(text);
  }
}
