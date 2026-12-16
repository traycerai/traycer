/**
 * What the review desk guards while the queue moves under the reviewer: a
 * target that changes is never decided without a press, an incomplete
 * selection decides nothing, a refusal ends the queue at once, and the
 * reader's scroll follows the pane it shows. Over a real `HostClient` and
 * in-memory host (`a2a-review-dialog-fixture.ts`).
 */
import { focusManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  A2aReviewDecideResponse,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import {
  REVIEW_ENVIRONMENT_ID,
  reviewSummary,
} from "@/lib/a2a-review/__tests__/a2a-review-fixtures";
import {
  approvedFor,
  checkboxOf,
  decideButton,
  dialogText,
  environmentListFailed,
  environments,
  flush,
  held,
  installHost,
  isDisabled,
  nextDecisionsSettled,
  openDesk,
  openDeskAndRead,
  openQueue,
  openRowButton,
  pollOnce,
  queue,
  readerId,
  receiptText,
  resetQueue,
  servedPage,
  setUpQueueTest,
  rowsOf,
  settle,
  tabText,
  tearDownQueueTest,
} from "./a2a-review-dialog-fixture";

vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const state = await import("./a2a-review-dialog-state");
  return { useHostClientForHostId: () => state.hostClient.current };
});

vi.mock("@/hooks/environment/use-environment-list-query", async () => {
  const state = await import("./a2a-review-dialog-state");
  return {
    useEnvironmentListQuery: () => ({
      data: { environments: state.environments.current },
      isError: state.environmentListFailed.current,
    }),
  };
});

beforeEach(async () => {
  await setUpQueueTest();
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  tearDownQueueTest();
  vi.useRealTimers();
});

/** Opens the desk over `rows` on a fake clock a poll can move, the first message read. */
async function openPolling(rows: A2aReviewSummary[]): Promise<void> {
  vi.useFakeTimers();
  // Polling pauses while the window is not focused.
  focusManager.setFocused(true);
  resetQueue(rows);
  installHost(queue);
  openQueue();
  await settle();
}

/** The queue as the next poll finds it: only `ids` are still waiting. */
async function pollLeaving(...ids: string[]): Promise<void> {
  queue.rows = queue.rows.filter((row) => ids.includes(row.reviewId));
  await pollOnce();
  await settle();
}

const reader = (): HTMLElement => screen.getByTestId("a2a-review-queue-reader");
const retargeted = (): HTMLElement | null =>
  screen.queryByTestId("a2a-review-queue-retargeted");

describe("a row's checkbox", () => {
  it("toggles once from a press on its label area, and not from the row's read button", async () => {
    await openDeskAndRead(rowsOf("r1", "r2"));
    const box = checkboxOf("r2");
    const label = document.querySelector(`label[for="${box.id}"]`);
    if (label === null) throw new Error("expected the checkbox's label");

    fireEvent.click(label);
    await flush();
    expect(checkboxOf("r2").getAttribute("aria-checked")).toBe("true");

    fireEvent.click(openRowButton("r2"));
    await flush();
    expect(checkboxOf("r2").getAttribute("aria-checked")).toBe("true");
    expect(checkboxOf("r1").getAttribute("aria-checked")).toBe("false");
  });
});

describe("the rules hint", () => {
  const team = (
    effectiveRole: "owner" | "admin" | "editor" | "viewer",
  ): void => {
    environments.current = [
      {
        environmentId: REVIEW_ENVIRONMENT_ID,
        label: "Acme",
        ownerKind: "organization",
        ownerId: "team-1",
        kind: "team",
        effectiveRole,
      },
    ];
  };
  const hint = (): HTMLElement | null =>
    screen.queryByTestId("a2a-review-queue-rules-hint");

  it("shows with this build's gate, a verified session and an admin role in the team", async () => {
    team("admin");
    await openDesk(rowsOf("r1"));

    expect(hint()?.textContent).toBe("Team settings → Permissions → Rules");
  });

  it.each([
    ["the role is not admin", (): void => team("editor")],
    [
      "the list re-read failed",
      (): void => {
        team("admin");
        environmentListFailed.current = true;
      },
    ],
    [
      "the build gate is off",
      (): void => {
        team("admin");
        vi.stubEnv("DEV", false);
      },
    ],
  ])("is hidden when %s", async (_name, arrange) => {
    arrange();
    try {
      await openDesk(rowsOf("r1"));
      expect(hint()).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("a target that changes under the reviewer", () => {
  it("never decides the new current message from the old Approve, and Continue re-arms", async () => {
    await openPolling(rowsOf("A", "B", "C"));
    expect(readerId()).toBe("A");
    const oldApprove = decideButton("approve", null);

    await pollLeaving("B", "C");

    expect(readerId()).toBe("B");
    expect(retargeted()?.textContent).toContain(
      "The message you were reading left the queue.",
    );
    expect(reader().contains(document.activeElement)).toBe(true);
    fireEvent.click(oldApprove);
    await settle();
    expect(queue.decided).toEqual([]);

    fireEvent.click(screen.getByTestId("a2a-review-queue-arm"));
    await settle();
    expect(retargeted()).toBeNull();
    const settled = nextDecisionsSettled(1);
    fireEvent.click(decideButton("approve", null));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await settled;
    expect(queue.decided.map((request) => request.reviewIds)).toEqual([["B"]]);
  });

  it("moves on to the message after the one decided, whichever ahead of it a poll removed", async () => {
    await openPolling(rowsOf("A", "B", "C", "D"));
    fireEvent.click(openRowButton("B"));
    await settle();
    expect(readerId()).toBe("B");
    await pollLeaving("B", "C", "D");
    expect(readerId()).toBe("B");

    const settled = nextDecisionsSettled(1);
    fireEvent.click(decideButton("approve", null));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await settled;
    await settle();

    expect(readerId()).toBe("C");
  });

  it("picks the first survivor after the current message when a poll removes several, disarmed", async () => {
    await openPolling(rowsOf("A", "B", "C", "D"));
    fireEvent.click(openRowButton("B"));
    await settle();
    await pollLeaving("C", "D");
    expect(readerId()).toBe("C");
    expect(retargeted()).not.toBeNull();
  });

  it("picks the last message before the current one when a poll removes it and every one after", async () => {
    await openPolling(rowsOf("A", "B", "C"));
    fireEvent.click(openRowButton("C"));
    await settle();
    await pollLeaving("A");
    expect(readerId()).toBe("A");
    expect(retargeted()).not.toBeNull();
  });

  it("leaves the empty reader without the retarget bar once the last message is decided", async () => {
    await openPolling(rowsOf("A"));
    const settled = nextDecisionsSettled(1);
    fireEvent.click(decideButton("approve", null));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await settled;
    await settle();
    expect(readerId()).toBeNull();
    expect(retargeted()).toBeNull();
    expect(screen.getByTestId("a2a-review-queue-empty")).toBeTruthy();
  });

  it("shows the empty reader disarmed, with focus on Nothing waiting, when a poll empties the queue", async () => {
    await openPolling(rowsOf("A", "B"));
    await pollLeaving();

    expect(readerId()).toBeNull();
    expect(document.activeElement?.textContent).toBe("Nothing waiting");
  });

  it("stays on the message it was reading when the decided one settles after the reviewer opened another and the next poll removes it", async () => {
    await openPolling(rowsOf("A", "B", "C"));
    const answer = held<A2aReviewDecideResponse>();
    queue.decide = () => answer.promise;
    fireEvent.click(decideButton("approve", null));
    await settle();
    fireEvent.click(openRowButton("B"));
    await settle();
    expect(readerId()).toBe("B");

    const settled = nextDecisionsSettled(1);
    queue.rows = rowsOf("B", "C");
    act(() => {
      answer.release(approvedFor(queue.decided[0]));
    });
    await settled;
    await settle();
    expect(readerId()).toBe("B");

    await pollLeaving("C");
    expect(readerId()).toBe("C");
    expect(retargeted()).not.toBeNull();
    expect(reader().contains(document.activeElement)).toBe(true);
  });
});

describe("a refusal of a decision", () => {
  it("ends in the refused state with counts only, and asks the queue for no further list", async () => {
    await openPolling(rowsOf("r1", "r2", "r3"));
    const listedBefore = queue.listed.length;
    queue.decide = () => ({ status: "refused", reason: "not_admin" });
    const settled = nextDecisionsSettled(1);
    fireEvent.click(decideButton("approve", null));
    await settle();
    await settled;
    await pollOnce();

    expect(
      screen.getByText("You're not an admin of this environment."),
    ).toBeTruthy();
    expect(dialogText()).not.toContain("r1");
    expect(queue.listed).toHaveLength(listedBefore);
  });
});

describe("a selection the list does not show whole", () => {
  it("decides nothing while one picked message is not shown, and everything once it is", async () => {
    const rows = Array.from({ length: 100 }, (_, index) =>
      reviewSummary(`r-${String(index + 1).padStart(3, "0")}`, {}),
    );
    await openPolling(rows);
    fireEvent.click(screen.getByTestId("a2a-review-queue-load-more"));
    await settle();
    fireEvent.click(checkboxOf("r-001"));
    fireEvent.click(checkboxOf("r-060"));
    await settle();
    fireEvent.change(screen.getByTestId("a2a-review-queue-comment"), {
      target: { value: "keep me" },
    });
    expect(decideButton("approve", 2)).toBeTruthy();

    // A row of page 1 left: page 1 now ends on another row, so page 2's
    // replacement asks for a cursor never answered, and is parked.
    queue.rows = queue.rows.filter((row) => row.reviewId !== "r-010");
    const page2 = held<undefined>();
    const served = queue.listed.length;
    queue.list = async (request) => {
      if (request.afterReviewId !== null) await page2.promise;
      return servedPage(request);
    };
    await pollOnce();
    await settle();
    expect(queue.listed.length).toBeGreaterThan(served);
    expect(
      screen.getByTestId("a2a-review-queue-selection-incomplete"),
    ).toBeTruthy();
    expect(isDisabled(decideButton("approve", 1))).toBe(true);
    expect(isDisabled(decideButton("reject", 1))).toBe(true);
    fireEvent.click(decideButton("approve", 1));
    await settle();
    expect(queue.decided).toEqual([]);
    const note = (): HTMLTextAreaElement =>
      screen.getByTestId<HTMLTextAreaElement>("a2a-review-queue-comment");
    expect(note().disabled).toBe(true);
    expect(note().value).toBe("keep me");

    page2.release(undefined);
    await settle();
    expect(
      screen.queryByTestId("a2a-review-queue-selection-incomplete"),
    ).toBeNull();
    expect(isDisabled(decideButton("approve", 2))).toBe(false);
    expect(note().disabled).toBe(false);
    expect(note().value).toBe("keep me");
  });
});

describe("a decision whose rows the queue no longer holds", () => {
  it("counts the one decided and says how many were no longer in the queue", async () => {
    await openDeskAndRead(rowsOf("r1", "r2", "r3"));
    fireEvent.click(checkboxOf("r1"));
    fireEvent.click(checkboxOf("r2"));
    await flush();
    queue.decide = (request) => {
      queue.rows = rowsOf("r3");
      return {
        status: "ok",
        environmentId: request.environmentId,
        results: [
          { reviewId: "r1", outcome: "approved" },
          { reviewId: "r2", outcome: "not_found" },
        ],
      };
    };
    const settled = nextDecisionsSettled(1);
    fireEvent.click(decideButton("approve", 2));
    await settled;
    await flush();

    expect(receiptText()).toBe(
      "Approved and queued for delivery · 1 no longer in this queue",
    );
    expect(tabText("waiting")).toBe("Waiting1");
    expect(tabText("decided")).toBe("Decided1");
  });
});

describe("the reader's scroll", () => {
  const scroller = (): HTMLElement =>
    screen.getByTestId("a2a-review-queue-reader-scroll");

  it("starts at the top on a different message, and keeps its place through an edit of the same pane", async () => {
    await openDeskAndRead(rowsOf("r1", "r2", "r3"));
    const first = scroller();
    first.scrollTop = 120;

    fireEvent.change(screen.getByTestId("a2a-review-queue-comment"), {
      target: { value: "typing" },
    });
    await flush();
    expect(scroller()).toBe(first);
    expect(first.scrollTop).toBe(120);

    fireEvent.click(openRowButton("r2"));
    await flush();
    expect(scroller()).not.toBe(first);
    expect(scroller().scrollTop).toBe(0);
  });

  it("starts at the top again on entering and leaving a selection", async () => {
    await openDeskAndRead(rowsOf("r1", "r2", "r3"));
    const single = scroller();
    single.scrollTop = 80;

    fireEvent.click(checkboxOf("r2"));
    await flush();
    const selection = scroller();
    expect(selection).not.toBe(single);
    selection.scrollTop = 60;

    const item = screen.getAllByTestId("a2a-review-queue-selection-expand")[0];
    fireEvent.click(item);
    await flush();
    expect(scroller()).toBe(selection);
    expect(selection.scrollTop).toBe(60);

    fireEvent.click(
      screen.getAllByTestId("a2a-review-queue-clear-selection")[0],
    );
    await flush();
    expect(scroller()).not.toBe(selection);
    expect(scroller().scrollTop).toBe(0);
  });

  it("starts at the top on moving between Waiting and Decided", async () => {
    await openDeskAndRead(rowsOf("r1", "r2"));
    const waiting = scroller();
    waiting.scrollTop = 40;

    fireEvent.click(screen.getByTestId("a2a-review-queue-tab-decided"));
    await flush();
    expect(scroller()).not.toBe(waiting);
    expect(scroller().scrollTop).toBe(0);
  });
});

describe("screening's note in the reader", () => {
  const withNote = (id: string, reviewNote: string): A2aReviewSummary =>
    reviewSummary(id, { reviewNote, reviewReason: "judge_escalated" });
  const toggle = (): HTMLElement | null =>
    screen.queryByTestId("a2a-review-queue-note-toggle");
  const note = (): HTMLElement => screen.getByTestId("a2a-review-queue-note");

  it("expands a long note and collapses it again, the note reachable by aria-controls and the reason above it", async () => {
    await openDeskAndRead([
      withNote("long-1", "A long screening note. ".repeat(20)),
      withNote("short", "Short note."),
      withNote("long-2", "Another long screening note. ".repeat(20)),
    ]);

    const button = toggle();
    if (button === null) throw new Error("expected a toggle for a long note");
    expect(button.textContent).toBe("Show more");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(
      document.getElementById(button.getAttribute("aria-controls") ?? ""),
    ).toBe(note());
    const reason = note().previousElementSibling;
    expect(reason?.textContent).not.toBe("");
    expect(reason?.textContent).not.toContain("screening note");

    fireEvent.click(button);
    expect(button.textContent).toBe("Show less");
    expect(button.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(button);
    expect(button.textContent).toBe("Show more");
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("shows no toggle for a short note, and a long note collapsed again once another message is read", async () => {
    await openDeskAndRead([
      withNote("long-1", "A long screening note. ".repeat(20)),
      withNote("short", "Short note."),
      withNote("long-2", "Another long screening note. ".repeat(20)),
    ]);
    const first = toggle();
    if (first === null) throw new Error("expected a toggle");
    fireEvent.click(first);
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(openRowButton("short"));
    await flush();
    expect(toggle()).toBeNull();
    expect(note().textContent).toBe("Short note.");

    fireEvent.click(openRowButton("long-2"));
    await flush();
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(toggle()?.textContent).toBe("Show more");
  });
});

describe("the keyboard in the list", () => {
  const open = (reviewId: string): HTMLElement => openRowButton(reviewId);

  it("moves focus to the next and the previous row's read button, and reads that message", async () => {
    await openDeskAndRead(rowsOf("r1", "r2", "r3"));
    open("r1").focus();

    fireEvent.keyDown(open("r1"), { key: "ArrowDown" });
    await flush();
    expect(document.activeElement).toBe(open("r2"));
    expect(readerId()).toBe("r2");

    fireEvent.keyDown(open("r2"), { key: "ArrowDown" });
    await flush();
    expect(document.activeElement).toBe(open("r3"));
    expect(readerId()).toBe("r3");

    fireEvent.keyDown(open("r3"), { key: "ArrowUp" });
    await flush();
    expect(document.activeElement).toBe(open("r2"));
    expect(readerId()).toBe("r2");
  });

  it("leaves focus and the message alone at the first and last rows, and with a modifier held", async () => {
    await openDeskAndRead(rowsOf("r1", "r2", "r3"));
    open("r1").focus();

    // Not handled: the key is left to the browser.
    expect(fireEvent.keyDown(open("r1"), { key: "ArrowUp" })).toBe(true);
    expect(document.activeElement).toBe(open("r1"));
    expect(readerId()).toBe("r1");

    expect(
      fireEvent.keyDown(open("r1"), { key: "ArrowDown", shiftKey: true }),
    ).toBe(true);
    expect(document.activeElement).toBe(open("r1"));
    expect(readerId()).toBe("r1");

    fireEvent.click(open("r3"));
    await flush();
    open("r3").focus();
    expect(fireEvent.keyDown(open("r3"), { key: "ArrowDown" })).toBe(true);
    expect(document.activeElement).toBe(open("r3"));
    expect(readerId()).toBe("r3");
  });

  it("makes a row's checkbox and its read button two Tab stops, and ignores the arrows on the checkbox", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await openDeskAndRead(rowsOf("r1", "r2"));
    checkboxOf("r1").focus();

    await user.tab();
    expect(document.activeElement).toBe(open("r1"));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(checkboxOf("r1"));

    fireEvent.keyDown(checkboxOf("r1"), { key: "ArrowDown" });
    await flush();
    expect(document.activeElement).toBe(checkboxOf("r1"));
    expect(readerId()).toBe("r1");
  });
});
