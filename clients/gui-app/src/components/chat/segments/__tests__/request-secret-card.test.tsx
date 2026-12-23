import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatRequestStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  OWNER_ACCESS,
  openRequestSession,
  REQUEST_IDS,
  seatRequests,
  settlement,
  stampOf,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);

vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));

import { RequestSecretCard } from "@/components/chat/segments/request-secret-card";

const SCOPE = {
  epicId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  imageWaitsFor: null,
  hostVersion: null,
  client: null,
};
const SECRET = { name: "STRIPE_KEY", reason: "To run the billing tests" };
const VALUE = "sk_test_secret_value_4242";
const REQUEST: ChatRequest = {
  id: "secret-1",
  blockId: "block-secret-1",
  kind: "secret",
  responders: "owner",
  settlement: null,
  payload: { name: SECRET.name },
};

let session: RequestSession;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_700_000_000_000 });
  session = openRequestSession(true);
  mockSession.handle = session.handle;
});

afterEach(() => {
  cleanup();
  session.handle.dispose();
  mockSession.handle = null;
  vi.useRealTimers();
});

function card(stamp: ChatRequestStamp): ReactNode {
  return (
    <ChatAttachmentScopeContext.Provider value={SCOPE}>
      <RequestSecretCard askedAt={null} stamp={stamp} secret={SECRET} />
    </ChatAttachmentScopeContext.Provider>
  );
}

function stamp(settled: Parameters<typeof stampOf>[2]): ChatRequestStamp {
  return { ...stampOf(REQUEST.id, null, settled), secret: SECRET };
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
  return session.sent.filter((frame) => frame.kind === "requestProvideSecret");
}

describe("RequestSecretCard", () => {
  it("sends the typed value once, and the settled card holds no value", () => {
    seatRequests(session, OWNER_ACCESS, [REQUEST]);
    const { rerender } = render(card(stamp(null)));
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
    const state = session.handle.store.getState();
    expect(
      JSON.stringify([state.pendingActions, state.acceptedActions]),
    ).not.toContain(VALUE);

    seatRequests(session, OWNER_ACCESS, []);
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
    seatRequests(session, OWNER_ACCESS, []);
    render(card(stamp(settlement({ outcome: "declined" }))));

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
    seatRequests(session, OWNER_ACCESS, [REQUEST]);
    render(card(stamp(null)));
    act(() => {
      session.callbacks().onRequestFrame({
        kind: "requestChanged",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        request: {
          ...REQUEST,
          settlement: settlement({ outcome: "provided" }),
        },
      });
      session.callbacks().onRequestFrame({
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

  it("gives two cards for the same request each their own form", () => {
    seatRequests(session, OWNER_ACCESS, [REQUEST]);
    render(
      <>
        {card(stamp(null))}
        {card(stamp(null))}
      </>,
    );

    const forms = Array.from(document.querySelectorAll("form"));
    const saves = screen.getAllByRole("button", { name: "Save" });

    expect(forms).toHaveLength(2);
    expect(forms[0].id).not.toBe(forms[1].id);
    expect(saves.map((save) => save.getAttribute("form"))).toEqual(
      forms.map((form) => form.id),
    );
  });

  it("skips with no value", () => {
    seatRequests(session, OWNER_ACCESS, [REQUEST]);
    render(card(stamp(null)));

    fireEvent.click(screen.getByRole("button", { name: "Skip" }));

    expect(provided()).toEqual([
      expect.objectContaining({ requestId: REQUEST.id, value: null }),
    ]);
  });
});
