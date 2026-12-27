import "../../../../../__tests__/test-browser-apis";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findNotice,
  minutesAgo,
  mountSkillsPage,
  needsApprovalRowButton,
  openNeedsApproval,
  queryNeedsApprovalRowButton,
  unmountSkillsPage,
  type SkillStoreShell,
  selectionBar,
} from "./skill-store-test-support";
import {
  ordinaryChangeSkill,
  shellWithSettlement,
} from "./skill-needs-approval-test-support";

vi.mock("@/components/diff/diff-content-primitive", async () => {
  const { DiffStandIn, DiffFrameStandIn } = await import("./diff-stand-in");
  return {
    DiffContentFrame: DiffFrameStandIn,
    DiffContentPrimitive: DiffStandIn,
  };
});

afterEach(unmountSkillsPage);

/** A shell with one change waiting on each of `skillIds`. */
function shellWaitingOn(skillIds: readonly string[]): SkillStoreShell {
  return shellWithSettlement(
    skillIds.map((skillId) =>
      ordinaryChangeSkill(skillId, `${skillId}-w1`, "Steps.", minutesAgo(30)),
    ),
  );
}

/**
 * Keeps each write's answer until the case sends it, and the most writes that
 * were unanswered at once. Set up before the page mounts, which takes the
 * shell's `request` as it is then.
 */
function answerByHand(shell: SkillStoreShell): {
  readonly unanswered: () => readonly string[];
  readonly mostUnanswered: () => number;
  readonly answer: (skillId: string) => void;
} {
  const held = new Map<string, () => void>();
  let most = 0;
  const request = shell.request;
  shell.request = async (route, body) => {
    const answer = request(route, body);
    if (route !== "write") return answer;
    const released = Promise.withResolvers<void>();
    // The shell has the call, its operation with it, before it first waits.
    held.set(String(shell.writes().at(-1)?.skillId), () => released.resolve());
    most = Math.max(most, held.size);
    await released.promise;
    return answer;
  };
  return {
    unanswered: () => [...held.keys()],
    mostUnanswered: () => most,
    answer: (skillId) => {
      const release = held.get(skillId);
      if (release === undefined)
        throw new Error(`no unanswered write for ${skillId}`);
      held.delete(skillId);
      release();
    },
  };
}

async function acceptAll(): Promise<HTMLElement> {
  const user = userEvent.setup();
  const strip = await openNeedsApproval();
  await user.click(
    within(strip).getByRole("checkbox", { name: "Select all waiting changes" }),
  );
  await user.click(
    within(selectionBar()).getByRole("button", { name: "Approve" }),
  );
  return strip;
}

describe("bulk Accept with several writes on their way at once", () => {
  it("sends the next before the first is answered, never leaves more than six unanswered, and counts them all", async () => {
    const skillIds = [
      "audit",
      "backup",
      "changelog",
      "docs",
      "errors",
      "flags",
      "gates",
      "hotfix",
    ];
    const shell = shellWaitingOn(skillIds);
    const writes = answerByHand(shell);
    mountSkillsPage(shell, "team", "admin");
    await acceptAll();

    await waitFor(() => expect(writes.unanswered()).toHaveLength(6));
    // One answer at a time, so each of those still to be sent goes as one ends.
    for (const _skillId of skillIds) {
      await waitFor(() => expect(writes.unanswered()).not.toHaveLength(0));
      writes.answer(writes.unanswered()[0]);
    }

    expect(await findNotice("Approved 8 changes.")).toBeTruthy();
    expect(shell.writes()).toHaveLength(8);
    expect(writes.mostUnanswered()).toBe(6);
  });

  it("counts the accepted and leaves the refused and the stale, when the answers come back out of order", async () => {
    const shell = shellWaitingOn(["audit", "backup", "changelog", "docs"]);
    const settle = shell.onWrite;
    shell.onWrite = (operation) => {
      if (operation.skillId === "backup")
        return { status: 409, body: { outcome: "stale" } };
      if (operation.skillId === "changelog")
        return { status: 500, body: { code: "internal_error" } };
      return settle(operation);
    };
    const writes = answerByHand(shell);
    mountSkillsPage(shell, "team", "admin");
    const strip = await acceptAll();

    await waitFor(() => expect(writes.unanswered()).toHaveLength(4));
    // The last sent is answered first.
    for (const skillId of ["docs", "changelog", "backup", "audit"])
      writes.answer(skillId);

    expect(
      await findNotice(
        "Approved 2 of 4. The rest changed or couldn't be saved.",
      ),
    ).toBeTruthy();
    await waitFor(() =>
      expect(queryNeedsApprovalRowButton(strip, "audit", false)).toBeNull(),
    );
    expect(queryNeedsApprovalRowButton(strip, "docs", false)).toBeNull();
    expect(needsApprovalRowButton(strip, "backup", false)).toBeTruthy();
    expect(needsApprovalRowButton(strip, "changelog", false)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
