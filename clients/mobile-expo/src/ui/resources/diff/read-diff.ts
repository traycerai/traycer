import {
  DEFAULT_GIT_FILE_DIFF_BYTE_BUDGET,
  DEFAULT_GIT_FILE_DIFFS_BYTE_BUDGET,
} from "@traycer/protocol/host/git-constants";
import type {
  GitChangedFile,
  GitGetFileDiffResponse,
} from "@traycer/protocol/host/git-schemas";
import { request } from "../../create/creation";
import { Recent } from "../files/load";
import { samplePatch, sampleText } from "../files/sample";
import type { Live } from "../read";
import { parsePatch, type DiffLine } from "./lines";

export interface FileDiff {
  readonly rows: readonly DiffLine[];
  readonly isBinary: boolean;
  /** Null when the whole diff is here. */
  readonly truncatedAfter: number | null;
}

export const recentDiffs = new Recent<FileDiff>(16);

function toDiff(answer: GitGetFileDiffResponse): FileDiff {
  return {
    rows: parsePatch(answer.patch),
    isBinary: answer.isBinary,
    truncatedAfter: answer.isTruncated
      ? (answer.truncatedAfterBytes ?? 0)
      : null,
  };
}

export async function readDiff(
  remote: Live | null,
  runningDir: string,
  file: GitChangedFile,
  ignoreWhitespace: boolean,
  full: boolean,
): Promise<FileDiff> {
  if (!remote) {
    const { patch, truncatedAfter } = samplePatch(file.path, full);
    return { rows: parsePatch(patch), isBinary: false, truncatedAfter };
  }
  return toDiff(
    await request(remote, "git.getFileDiff", {
      hostId: remote.hostId,
      runningDir,
      filePath: file.path,
      previousPath: file.previousPath,
      stage: file.stage,
      ignoreWhitespace,
      byteBudget: full ? null : DEFAULT_GIT_FILE_DIFF_BYTE_BUDGET,
    }),
  );
}

export const DIFFS_PER_READ = 10;

/** Up to `DIFFS_PER_READ` diffs, answered in the order they were asked for. */
export async function readDiffs(
  remote: Live,
  runningDir: string,
  files: readonly GitChangedFile[],
  ignoreWhitespace: boolean,
): Promise<readonly FileDiff[]> {
  const { diffs } = await request(remote, "git.getFileDiffs", {
    hostId: remote.hostId,
    runningDir,
    files: files.map((file) => ({
      filePath: file.path,
      previousPath: file.previousPath,
      stage: file.stage,
    })),
    ignoreWhitespace,
    byteBudget: DEFAULT_GIT_FILE_DIFFS_BYTE_BUDGET,
  });
  return diffs.map(toDiff);
}

/** The whole file after the change, for the lines a patch leaves out. */
export async function readNewSide(
  remote: Live | null,
  runningDir: string,
  file: GitChangedFile,
): Promise<readonly string[]> {
  if (!remote) return (sampleText(file.path).content ?? "").split("\n");
  const answer = await request(remote, "git.getFileContents", {
    hostId: remote.hostId,
    runningDir,
    filePath: file.path,
    previousPath: file.previousPath,
    stage: file.stage,
  });
  if (answer.newFile === null)
    throw new Error(answer.error ?? "Couldn’t load the rest of this file.");
  const lines = answer.newFile.contents.replaceAll("\r\n", "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}
