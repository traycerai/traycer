import {
  listBody,
  methodCount,
  nothingChanged,
  PROFILE_ID,
  REAUTH_DEFAULTS,
  renderReauth,
  type RecordedCall,
} from "./provider-profile-sign-in-again-test-support";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
} from "vitest";
import { toast } from "sonner";
import {
  AMBIENT_AUTH_PENDING_REPOLL_CAP,
  AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS,
} from "@/lib/providers/provider-ambient-auth";
import { PERSON_NOTICE_TEXT } from "@traycer-clients/shared/providers/profile-status";
import { REMOVED_PROFILE_PIN_TEXT } from "@/components/providers/profile-sync-copy";
import { PROVIDER_STATE_UNREADABLE_COPY } from "@/lib/providers/provider-settings-unreadable-error";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";

type AwaitAnswer = ResponseOfMethod<HostRpcRegistry, "providers.awaitLogin">;
type ListAnswer = ResponseOfMethod<HostRpcRegistry, "providers.list">;
interface Harness {
  readonly onOpenChange: Mock<(open: boolean) => void>;
  readonly selected: Mock<(profileId: string | null) => void>;
  readonly calls: readonly RecordedCall[];
  readonly cancelCount: () => number;
  readonly closeDialog: () => void;
}

const WAITING = nothingChanged({ kind: "waiting-for-profile" });
const NAMED = nothingChanged({ kind: "signed-in", profileId: PROFILE_ID });
const MORE_ASKS_THAN_THE_OLD_CAP = AMBIENT_AUTH_PENDING_REPOLL_CAP + 3;

function heldAnswer(): {
  readonly answer: Promise<AwaitAnswer>;
  readonly settle: (answer: AwaitAnswer) => void;
} {
  let settle: (answer: AwaitAnswer) => void = () => undefined;
  const answer = new Promise<AwaitAnswer>((resolve) => {
    settle = resolve;
  });
  return { answer, settle };
}

function renderWith(input: {
  readonly awaitAnswers: readonly (AwaitAnswer | Promise<AwaitAnswer>)[];
  readonly listFailuresAfterAwait: number;
  readonly listAfterAwait: ListAnswer | undefined;
}): Harness {
  return renderReauth({
    ...REAUTH_DEFAULTS,
    offers: true,
    outcome: null,
    holdAwait: false,
    ...input,
  });
}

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

function expectOpenAndUnsettled(
  harness: Harness,
  signedIn: MockInstance<typeof toast.success>,
): void {
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(harness.onOpenChange).not.toHaveBeenCalled();
  expect(harness.selected).not.toHaveBeenCalled();
  expect(signedIn).not.toHaveBeenCalled();
  expect(harness.cancelCount()).toBe(0);
}

describe("Sign in again while the host has not named the profile", () => {
  it("shows Not ready yet past the old re-ask cap, ends nowhere, then succeeds once on the named profile", async () => {
    vi.useFakeTimers();
    const signedIn = vi.spyOn(toast, "success");
    const final = heldAnswer();
    const harness = renderWith({
      awaitAnswers: [
        ...Array.from({ length: MORE_ASKS_THAN_THE_OLD_CAP }, () => WAITING),
        final.answer,
      ],
      listFailuresAfterAwait: 0,
      listAfterAwait: undefined,
    });
    const asks = MORE_ASKS_THAN_THE_OLD_CAP + 1;
    await advanceUntil(
      () => methodCount(harness.calls, "providers.awaitLogin") === asks,
    );
    expect(screen.getByText(PERSON_NOTICE_TEXT.waiting)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expectOpenAndUnsettled(harness, signedIn);

    final.settle(NAMED);
    await advanceUntil(() => harness.onOpenChange.mock.calls.length > 0);
    expect(harness.onOpenChange).toHaveBeenCalledWith(false);
    expect(signedIn).toHaveBeenCalledTimes(1);
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
    expect(methodCount(harness.calls, "providers.awaitLogin")).toBe(asks);
  });

  it("keeps waiting while the answer is held open, ends nowhere, then succeeds once on the named profile", async () => {
    const signedIn = vi.spyOn(toast, "success");
    const final = heldAnswer();
    const harness = renderWith({
      awaitAnswers: [final.answer],
      listFailuresAfterAwait: 0,
      listAfterAwait: undefined,
    });
    await waitFor(() => {
      expect(methodCount(harness.calls, "providers.awaitLogin")).toBe(1);
    });
    expect(screen.queryByText(PERSON_NOTICE_TEXT.waiting)).toBeNull();
    expectOpenAndUnsettled(harness, signedIn);

    final.settle(NAMED);
    await waitFor(() => {
      expect(harness.onOpenChange).toHaveBeenCalledWith(false);
    });
    expect(signedIn).toHaveBeenCalledTimes(1);
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
    expect(methodCount(harness.calls, "providers.awaitLogin")).toBe(1);
  });

  it.each(["Done", "Close", "Escape"] as const)(
    "closing the pending panel by %s cancels nothing, selects nothing and stops asking",
    async (how) => {
      vi.useFakeTimers();
      const harness = renderWith({
        awaitAnswers: Array.from({ length: 50 }, () => WAITING),
        listFailuresAfterAwait: 0,
        listAfterAwait: undefined,
      });
      await advanceUntil(
        () => screen.queryByRole("button", { name: "Done" }) !== null,
      );
      const done = screen.getByRole("button", { name: "Done" });
      if (how === "Escape") {
        act(() => {
          done.focus();
        });
        fireEvent.keyDown(done, { key: "Escape" });
      } else {
        fireEvent.click(screen.getByRole("button", { name: how }));
      }
      expect(harness.onOpenChange).toHaveBeenCalledWith(false);
      harness.closeDialog();
      const asked = methodCount(harness.calls, "providers.awaitLogin");
      await advance(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS * 10);
      expect(methodCount(harness.calls, "providers.awaitLogin")).toBe(asked);
      expect(harness.cancelCount()).toBe(0);
      expect(harness.selected).not.toHaveBeenCalled();
    },
  );
});

describe("Sign in again when the list read after a named result fails", () => {
  it("offers Retry, settles the same attempt on it and starts nothing again", async () => {
    const signedIn = vi.spyOn(toast, "success");
    const harness = renderWith({
      awaitAnswers: [NAMED],
      listFailuresAfterAwait: 1,
      listAfterAwait: undefined,
    });
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByText(PROVIDER_STATE_UNREADABLE_COPY)).toBeTruthy();
    expect(harness.onOpenChange).not.toHaveBeenCalled();
    expect(signedIn).not.toHaveBeenCalled();

    fireEvent.click(retry);
    await waitFor(() => {
      expect(harness.onOpenChange).toHaveBeenCalledWith(false);
    });
    expect(signedIn).toHaveBeenCalledTimes(1);
    expect(methodCount(harness.calls, "providers.startLogin")).toBe(1);
    expect(methodCount(harness.calls, "providers.awaitLogin")).toBe(1);
    expect(harness.cancelCount()).toBe(0);
  });

  it.each(["Close", "Escape"] as const)(
    "closes from %s without cancelling anything or selecting a profile",
    async (how) => {
      const harness = renderWith({
        awaitAnswers: [NAMED],
        listFailuresAfterAwait: 5,
        listAfterAwait: undefined,
      });
      const retry = await screen.findByRole("button", { name: "Retry" });
      if (how === "Escape") {
        // The dialog opens with focus on the profile's toggle, whose tooltip
        // would take the first Escape.
        act(() => {
          retry.focus();
        });
        fireEvent.keyDown(retry, { key: "Escape" });
      } else {
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
      }
      await waitFor(() => {
        expect(harness.onOpenChange).toHaveBeenCalledWith(false);
      });
      expect(harness.cancelCount()).toBe(0);
      expect(harness.selected).not.toHaveBeenCalled();
    },
  );
});

describe("Sign in again when the list records the named profile as removed", () => {
  it("shows Was removed with Done and does not close or select by itself", async () => {
    const signedIn = vi.spyOn(toast, "success");
    const live = { ...profile("live-b", "managed"), label: "Live B" };
    const harness = renderWith({
      awaitAnswers: [NAMED],
      listFailuresAfterAwait: 0,
      listAfterAwait: {
        ...listBody(true),
        providers: [provider("claude-code", [live])],
        removedProfiles: [
          { providerId: "claude-code", profileId: PROFILE_ID, aliases: [] },
        ],
      },
    });
    expect(await screen.findByText(REMOVED_PROFILE_PIN_TEXT)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
    expect(harness.onOpenChange).not.toHaveBeenCalled();
    expect(harness.selected).not.toHaveBeenCalled();
    expect(signedIn).not.toHaveBeenCalled();
  });
});
