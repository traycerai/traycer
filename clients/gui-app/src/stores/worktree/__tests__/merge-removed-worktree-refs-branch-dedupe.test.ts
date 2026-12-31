// While a hash-only send is live, each staging change can surface the same
// removed branch. Deduplicate by repo and branch to bound the evidence.
import { describe, expect, it } from "vitest";

import { mergeRemovedWorktreeRefs } from "@/stores/worktree/worktree-intent-staging-store";
import type { RemovedWorktreeRefs } from "@/lib/worktree/removed-worktree-refs";

describe("mergeRemovedWorktreeRefs: branch identity, not arrival count", () => {
  it("folding the SAME branch observation 101 times yields exactly one branch record (DRIVE RED)", () => {
    const observation: RemovedWorktreeRefs = {
      worktreePaths: new Set(["/repo-dedupe"]),
      branches: [
        {
          repoIdentifier: { owner: "acme", repo: "app" },
          branch: "feat/x",
        },
      ],
    };

    let held: RemovedWorktreeRefs | null = null;
    for (let i = 0; i < 101; i += 1) {
      held = mergeRemovedWorktreeRefs(held, observation);
    }

    expect(held).not.toBeNull();
    if (held === null) throw new Error("expected merged refs");
    expect(held.branches).toHaveLength(1);
    expect(held.branches[0]).toEqual({
      repoIdentifier: { owner: "acme", repo: "app" },
      branch: "feat/x",
    });
  });

  it("a DIFFERENT branch (or repo) still accumulates as its own record", () => {
    const first: RemovedWorktreeRefs = {
      worktreePaths: new Set(),
      branches: [
        { repoIdentifier: { owner: "acme", repo: "app" }, branch: "feat/x" },
      ],
    };
    const sameNameOtherRepo: RemovedWorktreeRefs = {
      worktreePaths: new Set(),
      branches: [
        { repoIdentifier: { owner: "acme", repo: "other" }, branch: "feat/x" },
      ],
    };
    const differentBranch: RemovedWorktreeRefs = {
      worktreePaths: new Set(),
      branches: [
        { repoIdentifier: { owner: "acme", repo: "app" }, branch: "feat/y" },
      ],
    };

    let held: RemovedWorktreeRefs | null = mergeRemovedWorktreeRefs(
      null,
      first,
    );
    held = mergeRemovedWorktreeRefs(held, sameNameOtherRepo);
    held = mergeRemovedWorktreeRefs(held, differentBranch);
    // Re-fold the very first observation again - it must not re-appear.
    held = mergeRemovedWorktreeRefs(held, first);

    expect(held?.branches).toHaveLength(3);
  });
});
