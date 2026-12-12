/**
 * A cloud-draft read holds one of four slots only while its own call is in
 * flight. Ending the account scope drops that count, and a turn taken
 * before the scope ended releases nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  claimCloudDraftTurn,
  endCloudDraftReadScope,
  resetCloudDraftReadAdmissionForTests,
  waitCloudDraftTurn,
  type CloudDraftTurn,
  type CloudDraftTurnInput,
} from "@/lib/drafts/cloud-draft-read-admission";

function turnInput(chatId: string): CloudDraftTurnInput {
  return {
    chatId,
    identityKey: chatId,
    headSha256: "head",
    hash: null,
    priority: "background",
    isCurrent: () => true,
  };
}

function holdTurns(prefix: string): readonly CloudDraftTurn[] {
  const turns: CloudDraftTurn[] = [];
  for (let index = 0; index < 4; index += 1) {
    const outcome = claimCloudDraftTurn(turnInput(`${prefix}-${index}`));
    if (outcome === null || outcome.status !== "go") {
      throw new Error(`no slot for ${prefix}-${index}`);
    }
    turns.push(outcome);
  }
  return turns;
}

function releaseFirst(turns: readonly CloudDraftTurn[]): void {
  for (const turn of turns) {
    turn.release();
    return;
  }
  throw new Error("no turn to release");
}

beforeEach(() => {
  resetCloudDraftReadAdmissionForTests();
});

afterEach(() => {
  resetCloudDraftReadAdmissionForTests();
});

describe("cloud-draft read admission", () => {
  it("claims four turns at once after the read scope ends while four earlier turns are still held", () => {
    holdTurns("earlier");
    endCloudDraftReadScope();
    const claimed = [0, 1, 2, 3].map((index) =>
      claimCloudDraftTurn(turnInput(`next-${index}`)),
    );
    expect(
      claimed.map((outcome) => (outcome === null ? "waiting" : outcome.status)),
    ).toEqual(["go", "go", "go", "go"]);
  });

  it("does not admit a fifth turn when a turn held before the scope ended is released", () => {
    const earlier = holdTurns("earlier");
    endCloudDraftReadScope();
    holdTurns("next");
    for (const turn of earlier) turn.release();
    expect(claimCloudDraftTurn(turnInput("fifth"))).toBeNull();
  });

  it("admits exactly one waiting turn when a turn taken after the scope ended is released", async () => {
    const earlier = holdTurns("earlier");
    endCloudDraftReadScope();
    const next = holdTurns("next");
    for (const turn of earlier) turn.release();
    const waiting = waitCloudDraftTurn(turnInput("waiting"));
    releaseFirst(next);
    const admitted = await waiting;
    const extra = claimCloudDraftTurn(turnInput("after"));
    expect([admitted.status, extra]).toEqual(["go", null]);
  });
});
