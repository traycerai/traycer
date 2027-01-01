/**
 * The review desk over a real `HostClient` and in-memory host
 * (`a2a-review-dialog-fixture.ts`): reading, selection, decisions, the auth and
 * opening lifetimes, and the states in place of the desk run the app's own
 * path. Cases that load several pages or decide across more than 100 messages
 * are in `a2a-review-queue-dialog-bulk.test.tsx`.
 */
import { focusManager } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  A2aReviewDecideResponse,
  A2aReviewDecideResult,
  A2aReviewListResponse,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { A2aReviewQueueDialogHost } from "@/components/a2a-review/a2a-review-queue-dialog";
import {
  earlierDecision,
  REVIEW_ENVIRONMENT_ID,
  reviewSummary,
} from "@/lib/a2a-review/__tests__/a2a-review-fixtures";
import { openA2aReviewQueue } from "@/lib/a2a-review/open-a2a-review-queue";
import { useA2aReviewQueueStore } from "@/stores/a2a-review/a2a-review-queue-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  appQueryClient,
  approvedFor,
  cachedQueueAnswers,
  checkboxOf,
  closeQueue,
  decideButton,
  dialogText,
  environments,
  flush,
  harnessWrapper,
  held,
  HOST_ID,
  installHost,
  isDisabled,
  narrow,
  nextAnswer,
  nextDecisionsSettled,
  openDesk,
  openDeskAndRead,
  openQueue,
  openRowAndRead,
  openRow,
  pollOnce,
  queue,
  readerBody,
  readerId,
  receiptText,
  refreshListPages,
  reopenQueue,
  resetQueue,
  rowElement,
  rowIds,
  setUpQueueTest,
  signInAs,
  tabText,
  tearDownQueueTest,
  VIEWER,
} from "./a2a-review-dialog-fixture";

// The host, the environment list and the window's width the desk reads are the fixture's.
// These cases exercise a known personal computer's RPC responses. A failed
// lookup followed by a team refusal uses the separate sign-in fallback.
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    data: { hosts: [{ hostId: HOST_ID, owner: { kind: "user", id: VIEWER } }] },
    isLoading: false,
    isError: false,
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", async () => {
  const state = await import("./a2a-review-dialog-state");
  return { useHostClientForHostId: () => state.hostClient.current };
});

vi.mock("@/hooks/environment/use-environment-list-query", async () => {
  const state = await import("./a2a-review-dialog-state");
  return {
    useEnvironmentListQuery: () => ({
      data: { environments: state.environments.current },
    }),
  };
});

vi.mock("@/hooks/ui/use-narrow-window", async (importActual) => {
  const actual =
    await importActual<typeof import("@/hooks/ui/use-narrow-window")>();
  const state = await import("./a2a-review-dialog-state");
  return { ...actual, useIsNarrowWindow: () => state.narrow.current };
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

const ENV = REVIEW_ENVIRONMENT_ID;
const three = (): A2aReviewSummary[] =>
  ["r1", "r2", "r3"].map((id) => reviewSummary(id, {}));

const comment = (): HTMLTextAreaElement =>
  screen.getByTestId<HTMLTextAreaElement>("a2a-review-queue-comment");

const decidedTab = async (): Promise<void> => {
  fireEvent.click(screen.getByTestId("a2a-review-queue-tab-decided"));
  await flush();
};

describe("A2aReviewQueueDialogHost", () => {
  it("renders nothing until the queue is opened, and nothing again once it closes", async () => {
    resetQueue([reviewSummary("r1", {})]);
    installHost(queue);
    render(<A2aReviewQueueDialogHost />, { wrapper: harnessWrapper() });
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => {
      openA2aReviewQueue({ hostId: null, environmentId: ENV });
    });
    expect(await screen.findByRole("dialog")).toBeTruthy();

    closeQueue();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  describe("reading", () => {
    it("reads the first message on a desktop window and no other, then each message its row opens", async () => {
      await openDeskAndRead(three());

      expect(queue.read).toEqual([{ environmentId: ENV, reviewIds: ["r1"] }]);
      expect(readerId()).toBe("r1");
      expect(readerBody()).not.toBeNull();

      await openRowAndRead("r2");

      expect(queue.read.map((request) => request.reviewIds)).toEqual([
        ["r1"],
        ["r2"],
      ]);
      expect(readerId()).toBe("r2");
    });

    it("reads nothing while a narrow window lists, then the one message a row opens, and Waiting returns to the list", async () => {
      narrow.current = true;
      await openDesk(three());

      expect(rowIds()).toEqual(["r1", "r2", "r3"]);
      expect(readerId()).toBeNull();
      expect(queue.read).toEqual([]);

      await openRowAndRead("r2");

      expect(queue.read).toEqual([{ environmentId: ENV, reviewIds: ["r2"] }]);
      expect(readerId()).toBe("r2");
      expect(screen.getByTestId("a2a-review-queue-back").textContent).toBe(
        "Waiting 3",
      );

      fireEvent.click(screen.getByTestId("a2a-review-queue-back"));
      await flush();

      expect(readerId()).toBeNull();
      expect(rowIds()).toEqual(["r1", "r2", "r3"]);
      expect(queue.read).toHaveLength(1);
    });

    it("shows the team's name and the Waiting and session Decided counts in the header", async () => {
      environments.current = [
        {
          environmentId: ENV,
          label: "Acme",
          ownerKind: "organization",
          ownerId: "team-1",
          kind: "team",
          effectiveRole: "admin",
        },
      ];
      await openDeskAndRead(three());

      expect(screen.getByTestId("a2a-review-queue-team").textContent).toBe(
        "· Acme",
      );
      expect(tabText("waiting")).toBe("Waiting3");
      expect(tabText("decided")).toBe("Decided0");

      const decided = nextDecisionsSettled(1);
      fireEvent.click(decideButton("approve", null));
      await decided;
      await flush();

      expect(tabText("waiting")).toBe("Waiting2");
      expect(tabText("decided")).toBe("Decided1");
    });

    it("says Nothing waiting for an empty queue, with a Close that closes it", async () => {
      await openDesk([]);

      expect(
        screen.getByText("Nothing waiting", { selector: "h2" }),
      ).toBeTruthy();
      expect(screen.getByTestId("a2a-review-queue-empty")).toBeTruthy();

      fireEvent.click(screen.getByTestId("a2a-review-queue-close"));

      expect(screen.queryByTestId("a2a-review-queue-dialog")).toBeNull();
    });
  });

  describe("names", () => {
    const PERSON = "user_01HZX3K7M8N9P0Q18D2K";
    const sentBy = (id: string, reviewId: string): A2aReviewSummary =>
      reviewSummary(reviewId, {
        sender: {
          principal: { kind: "user", id },
          environmentId: "env_sender",
          taskId: `task-${reviewId}`,
          agentId: `agent-${reviewId}`,
        },
      });

    it("says You only for the viewer's own principal, and a handle for anyone else", async () => {
      await openDeskAndRead([sentBy(VIEWER, "mine"), sentBy(PERSON, "theirs")]);

      const row = (id: string): string => rowElement(id)?.textContent ?? "";
      expect(row("mine")).toContain("You");
      expect(row("mine")).not.toContain("Person");
      expect(row("theirs")).toContain("Person 8D2K");
      expect(row("theirs")).not.toContain("You");
    });

    it("shows each full id behind its name, in a tooltip and in the Identifiers disclosure", async () => {
      await openDeskAndRead([sentBy(PERSON, "r1")]);
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const reader = screen.getByTestId("a2a-review-queue-reader");

      await user.hover(within(reader).getByText("Person 8D2K"));
      expect((await screen.findByRole("tooltip")).textContent).toBe(PERSON);

      const toggle = screen.getByTestId("a2a-review-queue-identifiers-toggle");
      const panel = screen.getByTestId("a2a-review-queue-identifiers");
      expect(panel.hasAttribute("hidden")).toBe(true);
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(panel.hasAttribute("hidden")).toBe(false);
      expect(panel.textContent).toContain(PERSON);
      expect(panel.textContent).toContain("agent-r1");
    });
  });

  describe("selection", () => {
    it("opens the selection panel with a counted decision, reads only the item expanded, and says how many are unopened", async () => {
      await openDeskAndRead(three());
      fireEvent.click(checkboxOf("r2"));
      fireEvent.click(checkboxOf("r3"));
      await flush();

      expect(screen.getByTestId("a2a-review-queue-selection")).toBeTruthy();
      expect(
        screen.getByTestId("a2a-review-queue-selection-hint").textContent,
      ).toBe("2 unopened.");
      expect(decideButton("approve", 2)).toBeTruthy();
      expect(decideButton("reject", 2)).toBeTruthy();
      expect(queue.read).toHaveLength(1);

      const expand = within(
        within(screen.getByTestId("a2a-review-queue-selection")).getAllByTestId(
          "a2a-review-queue-selection-item",
        )[0],
      ).getByTestId("a2a-review-queue-selection-expand");
      const read = nextAnswer("a2aReview.read", undefined);
      fireEvent.click(expand);
      await read;
      await flush();

      expect(queue.read.map((request) => request.reviewIds)).toEqual([
        ["r1"],
        ["r2"],
      ]);
      expect(
        screen.getByTestId("a2a-review-queue-selection-hint").textContent,
      ).toBe("1 unopened.");
    });

    it("removes one item, clears the selection, and selects every message shown", async () => {
      await openDeskAndRead(three());
      fireEvent.click(checkboxOf("r2"));
      fireEvent.click(checkboxOf("r3"));
      await flush();

      const items = within(
        screen.getByTestId("a2a-review-queue-selection"),
      ).getAllByTestId("a2a-review-queue-selection-item");
      fireEvent.click(
        within(items[1]).getByTestId("a2a-review-queue-selection-remove"),
      );
      await flush();
      expect(decideButton("approve", 1)).toBeTruthy();

      fireEvent.click(
        screen.getAllByTestId("a2a-review-queue-clear-selection")[0],
      );
      await flush();
      expect(screen.queryByTestId("a2a-review-queue-selection")).toBeNull();
      expect(decideButton("approve", null)).toBeTruthy();

      fireEvent.click(screen.getByTestId("a2a-review-queue-select-all"));
      await flush();
      expect(decideButton("approve", 3)).toBeTruthy();

      fireEvent.click(screen.getByTestId("a2a-review-queue-select-all"));
      await flush();
      expect(screen.queryByTestId("a2a-review-queue-selection")).toBeNull();
    });

    it("reads a row read-only during a selection: Back to N selected, no decision bar, and Back returns to it", async () => {
      await openDeskAndRead(three());
      fireEvent.click(checkboxOf("r2"));
      await flush();

      await openRowAndRead("r3");

      expect(readerId()).toBe("r3");
      expect(screen.queryByTestId("a2a-review-queue-approve")).toBeNull();
      expect(screen.queryByTestId("a2a-review-queue-reject")).toBeNull();
      expect(
        screen.getByTestId("a2a-review-queue-back-to-selection").textContent,
      ).toBe("Back to 1 selected");

      fireEvent.click(screen.getByTestId("a2a-review-queue-back-to-selection"));
      await flush();

      expect(decideButton("approve", 1)).toBeTruthy();
    });

    it("on a narrow window offers Review N selected, and the selection panel opens from it", async () => {
      narrow.current = true;
      await openDesk(three());
      fireEvent.click(checkboxOf("r1"));
      fireEvent.click(checkboxOf("r3"));
      await flush();

      expect(queue.read).toEqual([]);
      const review = screen.getByTestId("a2a-review-queue-review-selected");
      expect(review.textContent).toBe("Review 2 selected");

      fireEvent.click(review);
      await flush();

      expect(screen.getByTestId("a2a-review-queue-selection")).toBeTruthy();
      expect(decideButton("approve", 2)).toBeTruthy();
      expect(queue.read).toEqual([]);
    });
  });

  describe("one message decided on its own", () => {
    it("stays disabled until this message's body has loaded", async () => {
      const gate = held<undefined>();
      resetQueue(three());
      queue.readGate = gate.promise;
      installHost(queue);
      const asked = nextAnswer("a2aReview.list", null);
      openQueue();
      await asked;
      await flush();

      expect(isDisabled(decideButton("approve", null))).toBe(true);
      expect(isDisabled(decideButton("reject", null))).toBe(true);

      const read = nextAnswer("a2aReview.read", undefined);
      gate.release(undefined);
      await read;
      await flush();

      expect(isDisabled(decideButton("approve", null))).toBe(false);
    });

    it("offers Try again when the body fails to load, and decides once it has loaded", async () => {
      resetQueue(three());
      queue.readFails = true;
      installHost(queue);
      const asked = nextAnswer("a2aReview.list", null);
      openQueue();
      await asked;
      await waitFor(() => {
        expect(
          screen.queryByText("Couldn't load this message."),
        ).not.toBeNull();
      });
      expect(isDisabled(decideButton("approve", null))).toBe(true);

      queue.readFails = false;
      const read = nextAnswer("a2aReview.read", undefined);
      fireEvent.click(
        within(screen.getByTestId("a2a-review-queue-reader")).getByRole(
          "button",
          { name: "Try again" },
        ),
      );
      await read;
      await flush();

      expect(readerBody()).not.toBeNull();
      expect(isDisabled(decideButton("approve", null))).toBe(false);
    });

    it("sends one call for a double press in the same tick, then advances to the next message and moves focus to the reader", async () => {
      await openDeskAndRead(three());
      const answer = held<A2aReviewDecideResponse>();
      queue.decide = () => answer.promise;
      const approve = decideButton("approve", null);

      act(() => {
        fireEvent.click(approve);
        fireEvent.click(approve);
      });
      await waitFor(() => {
        expect(queue.decided).toHaveLength(1);
      });
      expect(queue.decided[0]).toMatchObject({
        reviewIds: ["r1"],
        decision: "approve",
        comment: null,
      });

      const settled = nextDecisionsSettled(1);
      act(() => {
        answer.release(approvedFor(queue.decided[0]));
      });
      await settled;
      await flush();

      expect(queue.decided).toHaveLength(1);
      expect(receiptText()).toBe("Approved and queued for delivery");
      expect(rowIds()).toEqual(["r2", "r3"]);
      expect(readerId()).toBe("r2");
      expect(document.activeElement?.getAttribute("data-testid")).toBe(
        "a2a-review-queue-reader",
      );
    });

    it("keeps the message current, with a Decided entry and Try again, when the call throws", async () => {
      await openDeskAndRead(three());
      queue.decide = () => {
        throw new Error("socket hang up");
      };
      const settled = nextDecisionsSettled(1);
      fireEvent.click(decideButton("approve", null));
      await settled;
      await flush();

      expect(receiptText()).toBe("1 not confirmed");
      expect(readerId()).toBe("r1");
      expect(rowIds()).toEqual(["r1", "r2", "r3"]);
      expect(
        within(rowElement("r1") ?? document.body).getByTestId(
          "a2a-review-queue-row-unconfirmed",
        ),
      ).toBeTruthy();

      await decidedTab();
      const entry = screen.getByTestId("a2a-review-queue-decided-entry");
      expect(entry.dataset.reviewId).toBe("r1");
      expect(entry.dataset.mark).toBe("unconfirmed");

      fireEvent.click(
        within(entry).getByTestId("a2a-review-queue-decided-retry"),
      );
      await flush();

      expect(readerId()).toBe("r1");
      expect(isDisabled(decideButton("approve", null))).toBe(true);
    });

    it("keeps a lost reply in Decided after its row leaves the queue", async () => {
      await openDeskAndRead(three());
      queue.decide = () => {
        throw new Error("socket hang up");
      };
      const settled = nextDecisionsSettled(1);
      fireEvent.click(decideButton("approve", null));
      await settled;
      await flush();

      // The server did decide it: the row leaves the queue.
      queue.rows = queue.rows.filter((row) => row.reviewId !== "r1");
      await refreshListPages();
      await flush();
      expect(rowIds()).toEqual(["r2", "r3"]);

      await decidedTab();
      const entry = screen.getByTestId("a2a-review-queue-decided-entry");
      expect(entry.dataset.reviewId).toBe("r1");
      expect(entry.dataset.mark).toBe("unconfirmed");
      expect(
        within(entry).queryByTestId("a2a-review-queue-decided-retry"),
      ).toBeNull();
    });

    it("keeps the selected messages selected when the call for them throws", async () => {
      await openDeskAndRead(three());
      fireEvent.click(checkboxOf("r2"));
      fireEvent.click(checkboxOf("r3"));
      await flush();
      queue.decide = () => {
        throw new Error("socket hang up");
      };
      const settled = nextDecisionsSettled(1);
      fireEvent.click(decideButton("approve", 2));
      await settled;
      await flush();

      expect(decideButton("approve", 2)).toBeTruthy();
      expect(receiptText()).toBe("2 not confirmed");
      await decidedTab();
      expect(
        screen.getAllByTestId("a2a-review-queue-decided-entry"),
      ).toHaveLength(2);
    });
  });

  describe("comments", () => {
    it("names the one sending agent for a message, and all N for a selection of several agents", async () => {
      await openDeskAndRead(three());
      expect(
        screen.getByLabelText("Comment to the sending agent (optional)"),
      ).toBeTruthy();

      fireEvent.click(checkboxOf("r1"));
      fireEvent.click(checkboxOf("r2"));
      await flush();

      expect(
        screen.getByLabelText("Comment to all 2 sending agents (optional)"),
      ).toBeTruthy();
    });

    it("refuses an over-limit comment: it says so and the decision buttons are disabled", async () => {
      await openDeskAndRead(three());

      fireEvent.change(comment(), { target: { value: "é".repeat(2049) } });

      expect(screen.getByText("This comment is too long.")).toBeTruthy();
      expect(isDisabled(decideButton("approve", null))).toBe(true);
      expect(isDisabled(decideButton("reject", null))).toBe(true);
    });

    it("sends no comment when none was written", async () => {
      await openDeskAndRead(three());
      const settled = nextDecisionsSettled(1);
      fireEvent.click(decideButton("approve", null));
      await settled;

      expect(queue.decided).toEqual([
        {
          environmentId: ENV,
          reviewIds: ["r1"],
          decision: "approve",
          comment: null,
        },
      ]);
    });

    it("sends the comment as written", async () => {
      await openDeskAndRead(three());
      fireEvent.change(comment(), { target: { value: "Looks fine" } });
      const settled = nextDecisionsSettled(1);
      fireEvent.click(decideButton("reject", null));
      await settled;

      expect(queue.decided).toEqual([
        {
          environmentId: ENV,
          reviewIds: ["r1"],
          decision: "reject",
          comment: "Looks fine",
        },
      ]);
    });

    it("keeps a draft for the message and for the selection it belongs to, never lending it to another", async () => {
      await openDeskAndRead(three());
      fireEvent.change(comment(), { target: { value: "for r1" } });

      await openRowAndRead("r2");
      expect(comment().value).toBe("");
      fireEvent.change(comment(), { target: { value: "for r2" } });
      openRow("r1");
      await flush();
      expect(comment().value).toBe("for r1");

      // A selection of r1 and r2 has a draft of its own.
      fireEvent.click(checkboxOf("r1"));
      fireEvent.click(checkboxOf("r2"));
      await flush();
      expect(comment().value).toBe("");
      fireEvent.change(comment(), { target: { value: "for the pair" } });

      // Another set, r1 and r3, does not inherit it.
      fireEvent.click(checkboxOf("r2"));
      fireEvent.click(checkboxOf("r3"));
      await flush();
      expect(comment().value).toBe("");

      // Back to the pair: its draft is still there.
      fireEvent.click(checkboxOf("r3"));
      fireEvent.click(checkboxOf("r2"));
      await flush();
      expect(comment().value).toBe("for the pair");
    });
  });

  describe("what a decision says it did", () => {
    async function decideOne(result: A2aReviewDecideResult): Promise<void> {
      await openDeskAndRead([reviewSummary("r1", {})]);
      queue.decide = (request) => ({
        status: "ok",
        environmentId: request.environmentId,
        results: [result],
      });
      const settled = nextDecisionsSettled(1);
      fireEvent.click(decideButton("approve", null));
      await settled;
      await flush();
    }

    const entryText = async (): Promise<string> => {
      await decidedTab();
      return screen.getByTestId("a2a-review-queue-decided-entry").textContent;
    };

    it("says an immediate approval is queued for delivery, not released", async () => {
      await decideOne({ reviewId: "r1", outcome: "approved" });

      expect(receiptText()).toBe("Approved and queued for delivery");
      expect(await entryText()).not.toContain("Released");
    });

    it("says a withheld approval was not released, with its reason", async () => {
      await decideOne({
        reviewId: "r1",
        outcome: "withheld",
        withheldReason: "sender_access",
      });

      expect(receiptText()).toBe("Approved, but not released");
      expect(await entryText()).toContain("The sender lost access");
    });

    it.each([
      ["approved", null, "Released for delivery"],
      ["releasing", null, "Release queued"],
      ["rejected", null, "Rejected"],
      [
        "withheld",
        "destination",
        "Not released: the bot can no longer be reached",
      ],
    ] as const)(
      "says what an earlier approval stands at in state %s",
      async (state, withheldReason, detail) => {
        await decideOne({
          reviewId: "r1",
          outcome: "already_reviewed",
          decision: earlierDecision({ decision: "approve" }),
          state,
          withheldReason,
        });

        const text = await entryText();
        expect(text).toContain(detail);
        expect(text.includes("Released for delivery")).toBe(
          state === "approved",
        );
        expect(document.body.textContent).not.toContain("PRIVATE");
      },
    );
  });

  describe("the states in place of the desk", () => {
    it("answers a not_admin refusal of the list with its copy and no actions", async () => {
      resetQueue([reviewSummary("r1", {})]);
      queue.list = () => ({ status: "refused", reason: "not_admin" });
      installHost(queue);
      openQueue();

      expect(
        await screen.findByText(
          "You're not an admin or editor of this environment.",
        ),
      ).toBeTruthy();
      expect(screen.queryByTestId("a2a-review-queue-approve")).toBeNull();
      expect(screen.queryAllByTestId("a2a-review-queue-row")).toEqual([]);
    });

    it("shows the computer refusal without asking the reviewer to move", async () => {
      resetQueue([reviewSummary("r1", {})]);
      queue.list = () => ({ status: "refused", reason: "not_personal_host" });
      installHost(queue);
      openQueue();

      expect(
        await screen.findByText("This computer can’t review messages for you."),
      ).toBeTruthy();
      expect(screen.queryByTestId("a2a-review-queue-approve")).toBeNull();
      expect(screen.queryAllByTestId("a2a-review-queue-row")).toEqual([]);
    });

    it("drops the desk for the not-admin copy when a decision is refused", async () => {
      await openDeskAndRead(three());
      queue.decide = () => ({ status: "refused", reason: "not_admin" });
      const settled = nextDecisionsSettled(1);
      fireEvent.click(decideButton("approve", null));
      await settled;
      await flush();

      expect(
        screen.getByText("You're not an admin or editor of this environment."),
      ).toBeTruthy();
      expect(screen.queryByTestId("a2a-review-queue-approve")).toBeNull();
      expect(screen.queryAllByTestId("a2a-review-queue-row")).toEqual([]);
    });

    it("asks to update Traycer when the host lacks a queue method", async () => {
      recordNegotiatedHostMethods(HOST_ID, [
        "a2aReview.list",
        "a2aReview.read",
      ]);
      installHost(queue);

      openQueue();

      expect(
        await screen.findByText(
          "Update Traycer on this computer to review messages.",
        ),
      ).toBeTruthy();
    });

    it("offers Try again for a failed list, and shows the rows once it answers", async () => {
      resetQueue([reviewSummary("r1", {})]);
      queue.list = () => {
        throw new Error("host failed");
      };
      installHost(queue);
      openQueue();
      expect(await screen.findByText("Couldn't load the queue.")).toBeTruthy();

      queue.list = null;
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      await waitFor(() => {
        expect(rowIds()).toEqual(["r1"]);
      });
    });
  });
});

describe("a row that left the queue stays dropped", () => {
  async function openWithTwoSelected(): Promise<void> {
    vi.useFakeTimers();
    // Polling pauses while the window is not focused.
    focusManager.setFocused(true);
    resetQueue([reviewSummary("r1", {}), reviewSummary("r2", {})]);
    installHost(queue);
    openQueue();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    fireEvent.click(checkboxOf("r1"));
    fireEvent.click(checkboxOf("r2"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(decideButton("approve", 2)).toBeTruthy();
  }

  const settle = async (): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
  };

  it("is not selected again when it returns on a later poll", async () => {
    await openWithTwoSelected();
    const r2 = queue.rows[1];

    queue.rows = [queue.rows[0]];
    await pollOnce();
    await settle();
    expect(rowIds()).toEqual(["r1"]);
    expect(decideButton("approve", 1)).toBeTruthy();

    queue.rows = [queue.rows[0], r2];
    await pollOnce();
    await settle();

    expect(rowIds()).toEqual(["r1", "r2"]);
    expect(checkboxOf("r2").getAttribute("aria-checked")).toBe("false");
    expect(checkboxOf("r1").getAttribute("aria-checked")).toBe("true");
  });

  it("is dropped by nothing while a refresh fails: the rows stand and so does the selection", async () => {
    await openWithTwoSelected();

    queue.list = () => {
      throw new Error("host failed");
    };
    await pollOnce();
    await settle();

    expect(screen.getByText("Couldn't refresh the queue.")).toBeTruthy();
    expect(rowIds()).toEqual(["r1", "r2"]);
    expect(decideButton("approve", 2)).toBeTruthy();
  });

  it("is dropped by nothing while a refresh is still loading, and by the refresh once it answers without the row", async () => {
    await openWithTwoSelected();
    const refresh = held<A2aReviewListResponse>();
    queue.list = () => refresh.promise;

    await pollOnce();

    expect(rowIds()).toEqual(["r1", "r2"]);
    expect(decideButton("approve", 2)).toBeTruthy();

    await act(async () => {
      refresh.release({
        status: "ok",
        environmentId: ENV,
        pendingCount: 1,
        reviews: [queue.rows[0]],
      });
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(rowIds()).toEqual(["r1"]);
    expect(decideButton("approve", 1)).toBeTruthy();
  });
});

describe("every opening reads the queue afresh", () => {
  const demoted = (): A2aReviewListResponse => ({
    status: "refused",
    reason: "not_admin",
  });

  it("shows nothing of a first opening when the next opens as a demoted admin, and purges that viewer's cache", async () => {
    resetQueue([reviewSummary("r1", {})]);
    queue.bodies = { r1: "FIRST-OPENING-BODY" };
    installHost(queue);
    openQueue();
    expect(await screen.findByText("FIRST-OPENING-BODY")).toBeTruthy();
    closeQueue();

    const answer = held<A2aReviewListResponse>();
    queue.list = () => answer.promise;
    reopenQueue();

    // Before the host answers: nothing of the first opening.
    expect(screen.queryAllByTestId("a2a-review-queue-row")).toEqual([]);
    expect(dialogText()).not.toContain("FIRST-OPENING-BODY");
    expect(screen.getByTestId("a2a-review-queue-loading")).toBeTruthy();

    act(() => {
      answer.release(demoted());
    });

    expect(
      await screen.findByText(
        "You're not an admin or editor of this environment.",
      ),
    ).toBeTruthy();
    expect(screen.queryAllByTestId("a2a-review-queue-row")).toEqual([]);
    expect(dialogText()).not.toContain("FIRST-OPENING-BODY");
    await waitFor(() => {
      expect(cachedQueueAnswers()).toEqual([]);
    });
  });

  describe("an opening serves the first verified viewer it sees", () => {
    const dialogIsOpen = (): boolean =>
      screen.queryByTestId("a2a-review-queue-dialog") !== null;

    /** An opening of viewer A whose list is held, with the answer to release. */
    async function openWithHeldList() {
      const first = held<A2aReviewListResponse>();
      let calls = 0;
      resetQueue([]);
      queue.list = (request) => {
        calls += 1;
        return calls === 1
          ? first.promise
          : {
              status: "ok",
              environmentId: request.environmentId,
              pendingCount: 1,
              reviews: [reviewSummary("row-of-later", {})],
            };
      };
      installHost(queue);
      openQueue();
      await waitFor(() => {
        expect(queue.listed).toHaveLength(1);
      });
      return {
        release: () => {
          act(() => {
            first.release({
              status: "ok",
              environmentId: ENV,
              pendingCount: 1,
              reviews: [reviewSummary("row-of-first", {})],
            });
          });
        },
      };
    }

    it("closes the queue in the transition A to B to A, made in one act, and drops a list answer held across it", async () => {
      const opening = await openWithHeldList();

      await act(async () => {
        await signInAs("viewer-B", "family-b", "1");
        await signInAs(VIEWER, "family-c", "1");
      });

      expect(dialogIsOpen()).toBe(false);
      expect(useA2aReviewQueueStore.getState().target).toBeNull();
      opening.release();
      await flush();
      expect(dialogIsOpen()).toBe(false);
      expect(screen.queryAllByTestId("a2a-review-queue-row")).toEqual([]);
      expect(queue.read).toEqual([]);
    });

    it("closes the queue in the transition verified, unverified, verified for one viewer, made in one act, and drops a body read and a decision held across it", async () => {
      await openDeskAndRead([reviewSummary("r1", {}), reviewSummary("r2", {})]);
      queue.bodies = { r2: "BODY-HELD-ACROSS-THE-LAPSE" };
      const readGate = held<undefined>();
      queue.readGate = readGate.promise;
      const decision = held<A2aReviewDecideResponse>();
      queue.decide = () => decision.promise;
      const settled = nextDecisionsSettled(1);
      fireEvent.click(decideButton("approve", null));
      await waitFor(() => {
        expect(queue.decided).toHaveLength(1);
      });
      openRow("r2");
      await waitFor(() => {
        expect(queue.read.at(-1)?.reviewIds).toEqual(["r2"]);
      });
      const listedBefore = queue.listed.length;

      act(() => {
        useAuthStore.setState({ status: "unverified" });
        useAuthStore.setState({ status: "signed-in" });
      });

      expect(dialogIsOpen()).toBe(false);
      act(() => {
        readGate.release(undefined);
        decision.release({
          status: "ok",
          environmentId: ENV,
          results: [{ reviewId: "r1", outcome: "approved" }],
        });
      });
      await settled;
      await flush();
      expect(dialogIsOpen()).toBe(false);
      expect(document.body.textContent).not.toContain(
        "BODY-HELD-ACROSS-THE-LAPSE",
      );
      expect(queue.listed).toHaveLength(listedBefore);
    });

    it("removes an ended opening's answers, so the next opening renders no row and reads no body until its own list answers", async () => {
      await openDeskAndRead([reviewSummary("earlier", {})]);
      closeQueue();
      expect(cachedQueueAnswers()).toEqual([]);
      const answer = held<A2aReviewListResponse>();
      queue.list = () => answer.promise;
      queue.read = [];

      reopenQueue();

      expect(rowIds()).toEqual([]);
      expect(dialogText()).not.toContain("earlier");
      expect(queue.read).toEqual([]);
      act(() => {
        answer.release({
          status: "ok",
          environmentId: ENV,
          pendingCount: 1,
          reviews: [reviewSummary("answered", {})],
        });
      });
      await waitFor(() => {
        expect(rowIds()).toEqual(["answered"]);
      });
      expect(dialogText()).not.toContain("earlier");
    });
  });

  it("never shows a first opening's late answer in the second", async () => {
    const firstOpening = held<A2aReviewListResponse>();
    let calls = 0;
    resetQueue([]);
    queue.list = (request) => {
      calls += 1;
      return calls === 1
        ? firstOpening.promise
        : {
            status: "ok",
            environmentId: request.environmentId,
            pendingCount: 1,
            reviews: [reviewSummary("row-of-second", {})],
          };
    };
    installHost(queue);
    openQueue();
    await waitFor(() => {
      expect(queue.listed).toHaveLength(1);
    });
    closeQueue();
    reopenQueue();
    await waitFor(() => {
      expect(rowIds()).toEqual(["row-of-second"]);
    });

    act(() => {
      firstOpening.release({
        status: "ok",
        environmentId: ENV,
        pendingCount: 1,
        reviews: [reviewSummary("row-of-first", {})],
      });
    });

    await flush();
    expect(rowIds()).toEqual(["row-of-second"]);
    expect(dialogText()).not.toContain("row-of-first");
  });

  it("shows a message read in the first opening only once the second reads it afresh", async () => {
    resetQueue([reviewSummary("r1", {})]);
    queue.bodies = { r1: "STALE-BODY" };
    installHost(queue);
    openQueue();
    expect(await screen.findByText("STALE-BODY")).toBeTruthy();
    closeQueue();

    queue.bodies = { r1: "FRESH-BODY" };
    const gate = held<undefined>();
    queue.readGate = gate.promise;
    reopenQueue();
    await waitFor(() => {
      expect(rowIds()).toEqual(["r1"]);
    });
    expect(dialogText()).not.toContain("STALE-BODY");

    const read = nextAnswer("a2aReview.read", undefined);
    gate.release(undefined);
    await read;
    await flush();

    expect(readerBody()).toBe("FRESH-BODY");
    expect(dialogText()).not.toContain("STALE-BODY");
  });
});

describe("a decision parked in the transport", () => {
  it("is never dispatched once its queue closes, though the call ahead of it lands afterwards", async () => {
    await openDeskAndRead([reviewSummary("r1", {}), reviewSummary("r2", {})]);
    const ahead = held<A2aReviewDecideResponse>();
    queue.decide = () => ahead.promise;
    // One decision of an opening that ended is still in the transport...
    fireEvent.click(decideButton("approve", null));
    await waitFor(() => {
      expect(queue.decided).toHaveLength(1);
    });
    closeQueue();
    // ...and a decision of the next opening waits behind it, then its queue closes.
    const read = nextAnswer("a2aReview.read", undefined);
    reopenQueue();
    await read;
    await flush();
    fireEvent.click(decideButton("approve", null));
    expect(queue.decided).toHaveLength(1);
    const settled = new Promise<void>((resolve) => {
      const stop = appQueryClient()
        .getMutationCache()
        .subscribe((event) => {
          if (event.type === "updated" && event.action.type === "error") {
            stop();
            resolve();
          }
        });
    });
    closeQueue();

    await act(async () => {
      ahead.release({
        status: "ok",
        environmentId: ENV,
        results: [{ reviewId: "r1", outcome: "approved" }],
      });
      await settled;
    });

    expect(queue.decided).toHaveLength(1);
  });
});
