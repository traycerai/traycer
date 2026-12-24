import {
  PROFILE_ID,
  ADD_FLOW_DEFAULTS,
  workProfile,
  renderAddFlow,
  methodCount,
  SIGNED_IN,
  nothingChanged,
  PICKED_COLOR,
  pickColor,
  type AddFlowHarness,
  type AwaitResponse,
} from "./provider-profile-add-flow-sign-in-outcomes-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AMBIENT_AUTH_PENDING_REPOLL_CAP,
  AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS,
} from "@/lib/providers/provider-ambient-auth";
import { PERSON_NOTICE_TEXT } from "@traycer-clients/shared/providers/profile-status";

interface Held {
  readonly answer: Promise<AwaitResponse>;
  readonly settle: (response: AwaitResponse) => void;
}

function heldAnswer(): Held {
  let settle: (response: AwaitResponse) => void = () => undefined;
  const answer = new Promise<AwaitResponse>((resolve) => {
    settle = resolve;
  });
  return { answer, settle };
}

const WAITING = nothingChanged({ kind: "waiting-for-profile" });
const NAMED = nothingChanged({ kind: "signed-in", profileId: PROFILE_ID });
const MORE_ASKS_THAN_THE_OLD_CAP = AMBIENT_AUTH_PENDING_REPOLL_CAP + 3;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Moves the fake clock one re-ask at a time until `done` holds. */
async function advanceUntil(done: () => boolean): Promise<void> {
  for (let step = 0; step < 100 && !done(); step += 1) {
    await advance(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS);
  }
  expect(done()).toBe(true);
}

function awaitCount(harness: AddFlowHarness): number {
  return methodCount(harness.messenger.calls, "providers.awaitLogin");
}

async function pressSignIn(): Promise<void> {
  await advanceUntil(
    () => screen.queryByRole("button", { name: "Sign in" }) !== null,
  );
  // Its save holds the named row's decision until `releaseRecolor`.
  pickColor(PICKED_COLOR);
  fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
}

function renderWaitingFlow(held: Held | null): AddFlowHarness {
  return renderAddFlow({
    ...ADD_FLOW_DEFAULTS,
    offers: true,
    profilesBefore: [],
    profilesAfter: [workProfile()],
    outcome: null,
    awaitAnswers: [
      ...Array.from({ length: MORE_ASKS_THAN_THE_OLD_CAP }, () => WAITING),
      ...(held === null ? [WAITING] : [held.answer]),
    ],
  });
}

/** The named row's decision appears; finishing it selects that row exactly once. */
async function chooseNamedRow(harness: AddFlowHarness): Promise<void> {
  await advanceUntil(() => screen.queryByText(SIGNED_IN) !== null);
  expect(harness.created).not.toHaveBeenCalled();
  act(() => {
    harness.releaseRecolor();
  });
  await advanceUntil(() => harness.created.mock.calls.length > 0);
  expect(harness.created).toHaveBeenCalledTimes(1);
  expect(harness.created).toHaveBeenCalledWith(PROFILE_ID);
  expect(screen.queryByRole("dialog")).toBeNull();
}

function expectPendingNotice(harness: AddFlowHarness): void {
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(screen.getByText(PERSON_NOTICE_TEXT.waiting)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(harness.created).not.toHaveBeenCalled();
  expect(methodCount(harness.calls, "providers.setEnabled")).toBe(0);
  expect(methodCount(harness.calls, "providers.cancelLogin")).toBe(0);
}

describe("Add a profile while the host has not named the profile", () => {
  it("shows Not ready yet past the old re-ask cap and selects only the named row once it arrives", async () => {
    const final = heldAnswer();
    const harness = renderWaitingFlow(final);
    await pressSignIn();

    await advanceUntil(
      () => awaitCount(harness) === MORE_ASKS_THAN_THE_OLD_CAP + 1,
    );
    expectPendingNotice(harness);

    final.settle(NAMED);
    await chooseNamedRow(harness);
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
  });

  it("keeps waiting while the answer is held open, then selects only the named row once", async () => {
    const final = heldAnswer();
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [workProfile()],
      outcome: null,
      awaitAnswers: [final.answer],
    });
    await pressSignIn();
    await advanceUntil(() => awaitCount(harness) === 1);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.queryByText(PERSON_NOTICE_TEXT.waiting)).toBeNull();
    expect(harness.created).not.toHaveBeenCalled();

    final.settle(NAMED);
    await chooseNamedRow(harness);
  });

  it.each(["Done", "Close", "Escape"] as const)(
    "closing the pending dialog by %s cancels nothing, selects nothing and stops asking",
    async (how) => {
      const harness = renderWaitingFlow(null);
      await pressSignIn();
      await advanceUntil(
        () => awaitCount(harness) === MORE_ASKS_THAN_THE_OLD_CAP + 1,
      );
      expectPendingNotice(harness);

      if (how === "Escape") {
        fireEvent.keyDown(document, { key: "Escape" });
      } else {
        fireEvent.click(screen.getByRole("button", { name: how }));
      }
      await advance(0);
      expect(screen.queryByRole("dialog")).toBeNull();
      const asked = awaitCount(harness);
      await advance(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS * 5);
      expect(awaitCount(harness)).toBe(asked);
      expect(methodCount(harness.calls, "providers.cancelLogin")).toBe(0);
      expect(harness.created).not.toHaveBeenCalled();
    },
  );
});
