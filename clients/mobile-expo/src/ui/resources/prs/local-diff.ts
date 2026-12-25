import {
  prLocalDiffFileKey,
  prLocalDiffPathKey,
  prLocalDiffPreviousSideKey,
} from "@/lib/pr/pr-local-diff-file-key";
import {
  DEFAULT_PR_LOCAL_DIFF_BYTE_BUDGET,
  DEFAULT_PR_LOCAL_FILE_DIFF_BYTE_BUDGET,
  type PrDetailCore,
  type PrGetLocalDiffRequest,
  type PrLocalDiffSummaryFileV11,
  type PrLocalDiffUnavailableReason,
} from "@traycer/protocol/host/pr-schemas";
import { request } from "../../create/creation";
import type { DiffSource } from "../diff/bundle-diffs";
import { parsePatch } from "../diff/lines";
import { samplePatch } from "../files/sample";
import { labStress } from "../lab-stress";
import type { Live } from "../read";
import { stressRange } from "./sample-cases";

export const unavailableText: Record<PrLocalDiffUnavailableReason, string> = {
  "no-local-checkout":
    "This computer has no worktree for this pull request, so there is no local diff to read.",
  "repo-mismatch":
    "The worktree this PR came from doesn’t hold this repository. An uninitialized submodule is the most likely reason.",
  "ref-unavailable":
    "The local checkout is missing one end of the range. Fetching the base branch usually fixes it.",
  "no-merge-base":
    "The two branches share no history locally, so there is no merge base to diff from.",
  "git-unavailable": "Git could not be run against this checkout.",
};

export type PrFile = PrLocalDiffSummaryFileV11;

/** The checkout a pull request was pushed from, as the computer names it. */
interface Target {
  readonly checkout: Pick<
    PrGetLocalDiffRequest,
    "epicId" | "linkGroupKey" | "repoIdentifier" | "repoRole"
  >;
  readonly range: Pick<
    PrGetLocalDiffRequest,
    "baseRefName" | "headRefName" | "expectedHeadOid"
  >;
}

export function localTarget(core: PrDetailCore, epicId: string): Target | null {
  const { linkGroupKey, repoIdentifier, repoRole, baseRefName, headRefName } =
    core;
  if (linkGroupKey === null || baseRefName === null || headRefName === null)
    return null;
  return {
    checkout: { epicId, linkGroupKey, repoIdentifier, repoRole },
    range: { baseRefName, headRefName, expectedHeadOid: core.headRefOid },
  };
}

export type PrRange =
  | {
      readonly kind: "unavailable";
      readonly reason: PrLocalDiffUnavailableReason;
    }
  | {
      readonly kind: "range";
      /** Names the two commits. */
      readonly key: string;
      readonly runningDir: string | null;
      readonly baseRef: string;
      readonly mergeBaseOid: string;
      readonly headOid: string;
      /** GitHub is at another commit. */
      readonly isStale: boolean;
      readonly files: readonly PrFile[];
      /** Every patch at once, from computers that can't send them one by one. */
      readonly patches: ReadonlyMap<string, string | null> | null;
    };

export async function readRange(
  remote: Live | null,
  target: Target | null,
  ignoreWhitespace: boolean,
): Promise<PrRange> {
  if (!remote) return labStress ? stressRange : sampleRange;
  if (!target) return { kind: "unavailable", reason: "no-local-checkout" };
  const asked = { ...target.checkout, ...target.range, ignoreWhitespace };
  if (remote.unaryVersion("pr.getLocalDiffSummary") !== null) {
    const answer = await request(remote, "pr.getLocalDiffSummary", asked);
    if (answer.kind === "unavailable") return answer;
    return {
      kind: "range",
      key: `${answer.mergeBaseOid}..${answer.localHeadOid}`,
      runningDir: answer.runningDir,
      baseRef: answer.resolvedBaseRef,
      mergeBaseOid: answer.mergeBaseOid,
      headOid: answer.localHeadOid,
      isStale: answer.isStale,
      files: answer.files,
      patches: null,
    };
  }
  const answer = await request(remote, "pr.getLocalDiff", {
    ...asked,
    byteBudget: DEFAULT_PR_LOCAL_DIFF_BYTE_BUDGET,
  });
  if (answer.kind === "unavailable") return answer;
  return {
    kind: "range",
    key: `whole:${answer.mergeBaseOid}..${answer.localHeadOid}`,
    runningDir: null,
    baseRef: answer.resolvedBaseRef,
    mergeBaseOid: answer.mergeBaseOid,
    headOid: answer.localHeadOid,
    isStale: answer.isStale,
    files: answer.files.map(({ patch: _patch, ...file }) => ({
      ...file,
      pathBytes: null,
      previousPathBytes: null,
    })),
    patches: new Map(
      answer.files.map((file) => [
        prLocalDiffPathKey(file.path, null),
        file.patch,
      ]),
    ),
  };
}

const sampleRange: PrRange = {
  kind: "range",
  key: "sample",
  runningDir: null,
  baseRef: "main",
  mergeBaseOid: "",
  headOid: "",
  isStale: false,
  files: [
    {
      path: "src/checkout/Address.tsx",
      previousPath: null,
      status: "modified",
      insertions: 1,
      deletions: 1,
      isBinary: false,
      pathBytes: null,
      previousPathBytes: null,
    },
  ],
  patches: new Map([
    [
      "p:src/checkout/Address.tsx",
      samplePatch("src/checkout/Address.tsx", false).patch,
    ],
  ]),
};

/** `onMoved` hears that the checkout no longer has the range's commits. */
export function prDiffs({
  remote,
  target,
  range,
  ignoreWhitespace,
  onMoved,
}: {
  remote: Live | null;
  target: Target | null;
  range: Extract<PrRange, { kind: "range" }>;
  ignoreWhitespace: boolean;
  onMoved: () => void;
}): DiffSource<PrFile> {
  const { patches } = range;
  return {
    keyOf: prLocalDiffFileKey,
    pathOf: (file) => file.path,
    revisionOf: (file) =>
      `${range.key}:${ignoreWhitespace}:${prLocalDiffPreviousSideKey(file)}`,
    pageSize: 1,
    read: (files, full) =>
      Promise.all(
        files.map(async (file) => {
          if (patches !== null) {
            const patch = patches.get(prLocalDiffFileKey(file)) ?? null;
            if (patch === null)
              throw new Error(
                "Not loaded. The whole diff is larger than this computer sends.",
              );
            return {
              rows: parsePatch(patch),
              isBinary: file.isBinary,
              truncatedAfter: null,
            };
          }
          if (!remote || !target) throw new Error("Disconnected");
          const answer = await request(remote, "pr.getLocalFileDiff", {
            ...target.checkout,
            mergeBaseOid: range.mergeBaseOid,
            headOid: range.headOid,
            path: file.path,
            previousPath: file.previousPath,
            pathBytes: file.pathBytes,
            previousPathBytes: file.previousPathBytes,
            ignoreWhitespace,
            byteBudget: full ? null : DEFAULT_PR_LOCAL_FILE_DIFF_BYTE_BUDGET,
          });
          if (answer.kind === "unavailable") {
            if (answer.reason === "ref-unavailable") onMoved();
            throw new Error(
              "This file’s diff is no longer available from the local checkout.",
            );
          }
          return {
            rows: parsePatch(answer.patch),
            isBinary: answer.isBinary,
            truncatedAfter: answer.isTruncated
              ? (answer.truncatedAfterBytes ??
                DEFAULT_PR_LOCAL_FILE_DIFF_BYTE_BUDGET)
              : null,
          };
        }),
      ),
    readNewSide: null,
  };
}
