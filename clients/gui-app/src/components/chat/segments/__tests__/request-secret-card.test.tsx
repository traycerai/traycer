// First: registers the module mocks the card's real hooks need.
import {
  card,
  mountHarness,
  renderInChat,
  REQUEST,
  SECRET,
  stamp,
  openCardSession,
  VALUE,
} from "./request-secret-card-test-support";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  __resetEpicDraftGuardForTests,
  epicHoldsUnsavedDraft,
} from "@/lib/epics/epic-draft-guard";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  OWNER_ACCESS,
  REQUEST_IDS,
  seatRequests,
  settlement,
  VIEWER_ACCESS,
} from "@/stores/chats/__tests__/request-test-support";

const session = openCardSession();

afterEach(() => {
  cleanup();
  __resetEpicDraftGuardForTests();
  coolAllEpics();
});

/** The host is a computer in no environment. */
function onOwnComputer() {
  return mountHarness({
    "environment.status": () => environmentStatusFixture({ principal: null }),
  });
}

/** Every footer button but the toggle: all disabled, with which carries a check. */
function frozenFooter(toggle: HTMLElement) {
  const buttons = screen
    .getAllByRole("button")
    .filter((button) => button !== toggle);
  for (const button of buttons) {
    expect(button.hasAttribute("disabled")).toBe(true);
  }
  return buttons.map((button) => ({
    name: button.textContent,
    checked: button.querySelector(".lucide-check") !== null,
  }));
}

function provided() {
  return session().sent.filter(
    (frame) => frame.kind === "requestProvideSecret",
  );
}

describe("RequestSecretCard", () => {
  it("sends the typed value once, and the settled card holds no value", async () => {
    seatRequests(session(), OWNER_ACCESS, [REQUEST]);
    const { rerender } = renderInChat(onOwnComputer(), card(stamp(null)));
    await screen.findByText("Saved to Settings › Secrets.");
    expect(screen.getByText("Needs you")).toBeDefined();
    expect(screen.getByText("Secret")).toBeDefined();
    expect(screen.getByText(SECRET.reason)).toBeDefined();

    const input = screen.getByLabelText("Value for STRIPE_KEY");
    expect(input.getAttribute("type")).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "Show value" }));
    expect(input.getAttribute("type")).toBe("text");
    fireEvent.click(screen.getByRole("button", { name: "Hide value" }));
    fireEvent.change(input, {
      target: { value: VALUE },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(provided()).toEqual([
      expect.objectContaining({ requestId: REQUEST.id, value: VALUE }),
    ]);
    const state = session().handle.store.getState();
    expect(
      JSON.stringify([state.pendingActions, state.acceptedActions]),
    ).not.toContain(VALUE);

    act(() => seatRequests(session(), OWNER_ACCESS, []));
    rerender(card(stamp(settlement({ outcome: "provided" }))));
    expect(document.querySelector("[data-request-line]")).toBeNull();
    const toggle = screen.getByRole("button", { expanded: false });
    expect(toggle.textContent).toContain("Saved");
    expect(toggle.textContent).toContain("STRIPE_KEY");
    fireEvent.click(toggle);
    const settledInput = screen.getByLabelText("Value for STRIPE_KEY");
    expect(settledInput.hasAttribute("disabled")).toBe(true);
    expect((settledInput as HTMLInputElement).value).not.toContain(VALUE);
    expect(document.body.innerHTML).not.toContain(VALUE);
    expect(frozenFooter(toggle)).toEqual([
      { name: "Saved", checked: true },
      { name: "Skip", checked: false },
    ]);
  });

  it("opens a skipped secret to the frozen card with Skipped marked and an empty field", () => {
    seatRequests(session(), OWNER_ACCESS, []);
    renderInChat(
      onOwnComputer(),
      card(stamp(settlement({ outcome: "declined" }))),
    );

    const toggle = screen.getByRole("button", { expanded: false });
    expect(toggle.textContent).toContain("Skipped");
    fireEvent.click(toggle);

    expect(screen.getByLabelText("Value for STRIPE_KEY")).toHaveProperty(
      "value",
      "",
    );
    expect(frozenFooter(toggle)).toEqual([
      { name: "Save", checked: false },
      { name: "Skipped", checked: true },
    ]);
  });

  it("stays saved when the request closes before its settled row is read", () => {
    seatRequests(session(), OWNER_ACCESS, [REQUEST]);
    renderInChat(onOwnComputer(), card(stamp(null)));
    act(() => {
      session()
        .callbacks()
        .onRequestFrame({
          kind: "requestChanged",
          hasBinaryPayload: false,
          ...REQUEST_IDS,
          request: {
            ...REQUEST,
            settlement: settlement({ outcome: "provided" }),
          },
        });
      session()
        .callbacks()
        .onRequestFrame({
          kind: "requestClosed",
          hasBinaryPayload: false,
          ...REQUEST_IDS,
          requestId: REQUEST.id,
        });
    });
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(
      screen.getByRole("button", { expanded: false, name: /Saved/ }),
    ).toBeDefined();
  });

  it("gives two cards for the same request each their own form", async () => {
    seatRequests(session(), OWNER_ACCESS, [REQUEST]);
    renderInChat(
      onOwnComputer(),
      <>
        {card(stamp(null))}
        {card(stamp(null))}
      </>,
    );
    await screen.findAllByLabelText("Value for STRIPE_KEY");

    const forms = Array.from(document.querySelectorAll("form"));
    const saves = screen.getAllByRole("button", { name: "Save" });

    expect(forms).toHaveLength(2);
    expect(forms[0].id).not.toBe(forms[1].id);
    expect(saves.map((save) => save.getAttribute("form"))).toEqual(
      forms.map((form) => form.id),
    );
  });

  it("skips with no value", () => {
    seatRequests(session(), OWNER_ACCESS, [REQUEST]);
    renderInChat(onOwnComputer(), card(stamp(null)));

    fireEvent.click(screen.getByRole("button", { name: "Skip" }));

    expect(provided()).toEqual([
      expect.objectContaining({ requestId: REQUEST.id, value: null }),
    ]);
  });

  it("holds the open task's draft guard while typing a secret and releases it on clear or settlement", async () => {
    seatRequests(session(), OWNER_ACCESS, [REQUEST]);
    const handle = warmTask(REQUEST_IDS.epicId, []);
    const { rerender } = renderInChat(
      onOwnComputer(),
      <EpicSessionContext.Provider value={handle}>
        {card(stamp(null))}
      </EpicSessionContext.Provider>,
    );
    const input = await screen.findByLabelText("Value for STRIPE_KEY");
    expect(epicHoldsUnsavedDraft(REQUEST_IDS.epicId)).toBe(false);

    fireEvent.change(input, { target: { value: VALUE } });
    expect(epicHoldsUnsavedDraft(REQUEST_IDS.epicId)).toBe(true);

    fireEvent.change(input, { target: { value: "" } });
    expect(epicHoldsUnsavedDraft(REQUEST_IDS.epicId)).toBe(false);

    fireEvent.change(input, { target: { value: VALUE } });
    expect(epicHoldsUnsavedDraft(REQUEST_IDS.epicId)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    act(() => seatRequests(session(), OWNER_ACCESS, []));
    rerender(
      <EpicSessionContext.Provider value={handle}>
        {card(stamp(settlement({ outcome: "provided" })))}
      </EpicSessionContext.Provider>,
    );
    expect(epicHoldsUnsavedDraft(REQUEST_IDS.epicId)).toBe(false);
  });

  it("releases the open task's draft guard when the mounted card stops taking a value", async () => {
    seatRequests(session(), OWNER_ACCESS, [REQUEST]);
    const handle = warmTask(REQUEST_IDS.epicId, []);
    renderInChat(
      onOwnComputer(),
      <EpicSessionContext.Provider value={handle}>
        {card(stamp(null))}
      </EpicSessionContext.Provider>,
    );
    const input = await screen.findByLabelText("Value for STRIPE_KEY");

    fireEvent.change(input, { target: { value: VALUE } });
    expect(epicHoldsUnsavedDraft(REQUEST_IDS.epicId)).toBe(true);

    act(() => seatRequests(session(), OWNER_ACCESS, []));
    expect(screen.queryByLabelText("Value for STRIPE_KEY")).toBeNull();
    expect(epicHoldsUnsavedDraft(REQUEST_IDS.epicId)).toBe(false);

    act(() => seatRequests(session(), OWNER_ACCESS, [REQUEST]));
    expect(epicHoldsUnsavedDraft(REQUEST_IDS.epicId)).toBe(true);

    act(() => seatRequests(session(), VIEWER_ACCESS, [REQUEST]));
    expect(screen.getByText("Only Priya can answer this.")).toBeDefined();
    expect(epicHoldsUnsavedDraft(REQUEST_IDS.epicId)).toBe(false);
  });
});
