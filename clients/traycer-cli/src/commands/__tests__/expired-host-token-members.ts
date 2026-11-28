import { expect } from "vitest";
import { buildWorktreeDeleteCommand } from "../worktree-delete";
import { type Member, type Outcome } from "./expired-host-token-harness";

const WORKTREE = "/work/feature";
const BATCH = "worktree.deleteBatchByPath";

function completedWith(
  outcome: Outcome,
): Extract<Outcome, { kind: "completed" }> {
  if (outcome.kind !== "completed")
    expect.fail(`the command failed: ${outcome.message}`);
  return outcome;
}

function deleteServes(method: string): readonly unknown[] {
  if (method === BATCH)
    return [
      {
        kind: "target.complete",
        worktreePath: WORKTREE,
        deleted: true,
        hasBinaryPayload: false,
      },
    ];
  if (method === "worktree.deleteByPath")
    return [{ kind: "complete", deleted: true, hasBinaryPayload: false }];
  return [];
}

function deleteMember(title: string, lacksBatch: boolean): Member {
  return {
    title,
    faultedOpen: 0,
    prepare: (world) => {
      if (lacksBatch) world.host.lacks = [BATCH];
      world.host.serve = deleteServes;
    },
    start: (world) =>
      buildWorktreeDeleteCommand({ worktreePath: WORKTREE })(world.ctx),
    expectNormalResult: (outcome) => {
      expect(completedWith(outcome).result).toMatchObject({
        data: { worktreePath: WORKTREE, deleted: true },
        exitCode: 0,
      });
    },
  };
}

export const WORKTREE_DELETE_BATCH = deleteMember(
  "worktree delete, batch flow",
  false,
);
export const WORKTREE_DELETE_LEGACY = deleteMember(
  "worktree delete, legacy flow",
  true,
);
