import {
  LIST_KEY,
  REMOVE_KEY,
  REQUEST_LIMIT_MS,
  SECRET_1_ID,
  SECRET_2_ID,
  SECRET_REMOVED_ID,
  VERSION_1_ID,
  advance,
  asksForAccess,
  holdClock,
  host,
  liveNames,
  loseAnswer,
  makeSecret,
  pollList,
  removedKey,
  rowOf,
  secretRequests,
  settled,
  toListRow,
} from "./secrets-page-environment-test-support";
import {
  OTHER,
  STRIPE,
  THIRD,
  boxOf,
  confirmButton,
  isChecked,
  mountBulk,
  openConfirmation,
  removeSelected,
  rowAlert,
  selectAll,
  selectButton,
  selectedLine,
  tick,
} from "./secrets-bulk-remove-test-support";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { authnAnswer } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { openLimitsEditor } from "@/components/settings/secrets/__tests__/secret-row-test-support";

const unconfirmed = (name: string): string =>
  `Couldn't confirm ${name} was removed. Try again.`;

const removes = (requests: readonly string[]): string[] =>
  requests.filter((request) => request === "POST /remove");

/** Confirms on a held clock and runs to past the lost answer's read. */
async function confirmAndLose(): Promise<void> {
  holdClock();
  fireEvent.click(confirmButton());
  await advance(REQUEST_LIMIT_MS);
  await advance(0);
}

describe("a bulk Remove whose answer is lost", () => {
  it("settles each key by the list read after it", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER, THIRD],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY", "OTHER_KEY", "THIRD_KEY");
    await openConfirmation(user);
    loseAnswer(harness, REMOVE_KEY, () => {
      // STRIPE_KEY is gone; OTHER_KEY is listed among the removed.
      state.secrets = [OTHER, THIRD];
      state.removed = [
        removedKey(SECRET_2_ID, "OTHER_KEY", [
          host("dev-box", "requested", false),
        ]),
      ];
    });

    await confirmAndLose();

    // A key listed among the removed ones has no row either.
    expect(liveNames()).toEqual(["THIRD_KEY"]);
    expect(screen.queryByText("OTHER_KEY")).toBeNull();
    expect(isChecked(boxOf("THIRD_KEY"))).toBe(true);
    expect(rowAlert("THIRD_KEY")).toBe(unconfirmed("THIRD_KEY"));
    expect(selectedLine()).toBe("1 selected");
    expect(removes(secretRequests(harness))).toHaveLength(1);
  });

  it("goes by the page's newest list when that read fails too", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY", "OTHER_KEY");
    await openConfirmation(user);
    loseAnswer(harness, REMOVE_KEY, () => undefined);
    // The list is polled only while the window has focus.
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    onTestFinished(() => {
      focus.mockRestore();
    });
    holdClock();
    fireEvent.click(confirmButton());
    // Puts the list's next poll on the held clock, before the settling read.
    await advance(2_000);
    await act(() => pollList(harness));
    state.secrets = [OTHER];
    await advance(12_500);
    state.plainListFailing = true;
    await advance(1_000);

    expect(liveNames()).toEqual(["OTHER_KEY"]);
    expect(isChecked(boxOf("OTHER_KEY"))).toBe(true);
    expect(rowAlert("OTHER_KEY")).toBe(unconfirmed("OTHER_KEY"));
    expect(selectedLine()).toBe("1 selected");
  });

  it("never counts, names or sends a key the page's list has not named", async () => {
    const user = userEvent.setup();
    const { harness, state } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    // The access read names one key more than the page's list.
    const unlisted = makeSecret({
      secretId: SECRET_REMOVED_ID,
      name: "UNLISTED_KEY",
    });
    const answer = harness.cloudResponses.get(LIST_KEY);
    if (answer === undefined) throw new Error("No list handler");
    let widened = 0;
    harness.cloudResponses.set(LIST_KEY, (request) => {
      if (!asksForAccess(request)) return answer(request);
      widened += 1;
      return authnAnswer(200, {
        secrets: [...state.secrets, unlisted].map((secret) =>
          toListRow(secret, true),
        ),
        removed: [],
      });
    });
    // Domain limits is what reads access by itself.
    const panel = await openLimitsEditor(user, rowOf("STRIPE_KEY"));
    await user.click(within(panel).getByTestId("secret-access-cancel"));
    await settled(harness);
    expect(widened).toBeGreaterThan(0);

    await user.click(selectButton());
    await user.click(selectAll());
    expect(selectedLine()).toBe("2 selected");
    const dialog = await openConfirmation(user);
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["STRIPE_KEY", "OTHER_KEY"]);
    loseAnswer(harness, REMOVE_KEY, () => {
      state.plainListFailing = true;
    });

    await confirmAndLose();

    expect(
      harness.cloudRequests
        .filter((request) => request.url.endsWith("/secrets/remove"))
        .map((request) => request.body),
    ).toEqual([
      {
        secrets: [
          { secretId: SECRET_1_ID, versionId: VERSION_1_ID },
          { secretId: SECRET_2_ID, versionId: VERSION_1_ID },
        ],
      },
    ]);
    expect(liveNames()).toEqual(["STRIPE_KEY", "OTHER_KEY"]);
    expect(rowAlert("STRIPE_KEY")).toBe(unconfirmed("STRIPE_KEY"));
    expect(rowAlert("OTHER_KEY")).toBe(unconfirmed("OTHER_KEY"));
    expect(screen.queryByText("UNLISTED_KEY")).toBeNull();
  });
});

describe("a bulk Remove answered by a server failure", () => {
  it("leaves each key selected, saying it couldn't confirm", async () => {
    const user = userEvent.setup();
    const { harness } = await mountBulk({
      secrets: [STRIPE, OTHER],
      max: 100,
      roleStore: undefined,
    });
    await tick(user, "STRIPE_KEY", "OTHER_KEY");
    harness.cloudResponses.set(REMOVE_KEY, () =>
      authnAnswer(503, { code: "unavailable", error: "Unavailable" }),
    );

    await removeSelected(user);
    await waitFor(() => {
      expect(rowAlert("STRIPE_KEY")).toBe(unconfirmed("STRIPE_KEY"));
    });
    await settled(harness);

    expect(rowAlert("OTHER_KEY")).toBe(unconfirmed("OTHER_KEY"));
    expect(isChecked(boxOf("STRIPE_KEY"))).toBe(true);
    expect(isChecked(boxOf("OTHER_KEY"))).toBe(true);
  });
});
