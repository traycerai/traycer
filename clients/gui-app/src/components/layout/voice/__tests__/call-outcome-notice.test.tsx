/** The toast for a call that stops by itself with no box on screen to say so. */
import {
  advance,
  CALL,
  dial,
  dialLive,
  endCall,
  okMint,
  renew,
  setUpCall,
  settle,
  tearDownCall,
  world,
} from "./call-controller-harness";
import {
  act,
  fireEvent,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { toast } from "sonner";
import {
  atlas,
  selectBillingAccount,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { Toaster } from "@/components/ui/sonner";
import {
  claimFullscreen,
  releaseFullscreen,
  type FullscreenClaim,
} from "@/lib/sandbox/overlay-owner";
import { useReportCallInBox } from "@/stores/voice/call-bar-on-screen-store";
import { CallOutcomeNotice } from "../call-outcome-notice";
import {
  BUYING_CASES,
  SAYS_OF_BUYING,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../../__tests__/buying-cases";

const edges = vi.hoisted(() => ({
  openLink:
    vi.fn<(url: string, kind: string, event: object) => Promise<void>>(),
  route: vi.fn<(navigate: object, target: object) => void>(),
}));

// The OS handoff and the move to another screen are external boundaries.
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => edges.openLink,
}));
vi.mock("@/lib/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications")>()),
  routeNotificationForHost: edges.route,
}));

const LOST = "Call ended: connection lost.";

const raised: FullscreenClaim = {
  kind: "app",
  exit: () => undefined,
  pinnedRowKey: null,
};

/** A message box on screen that draws the running call's bar. */
function BoxOnScreen(): null {
  useReportCallInBox("bar");
  return null;
}

/** The session closes and no new one can be had: the call is over. */
async function dropCall(): Promise<void> {
  world().mint.mockImplementation(() =>
    Promise.resolve({ kind: "network-error", detail: "offline" }),
  );
  await renew();
  // The toast is published on a timer turn.
  await settle();
}

function toasts(): NodeListOf<Element> {
  return document.querySelectorAll("[data-sonner-toast]");
}

let notice: RenderResult;

function mountNotice(): void {
  notice = render(
    <>
      <RunnerHostContext value={world().runner}>
        <CallOutcomeNotice />
      </RunnerHostContext>
      <Toaster />
    </>,
  );
}

beforeEach(async () => {
  await setUpCall();
  mountNotice();
});

afterEach(async () => {
  releaseFullscreen(raised);
  act(() => {
    toast.dismiss();
  });
  await settle();
  tearDownCall();
  edges.openLink.mockReset();
  edges.route.mockReset();
  leaveBuyingCase();
});

describe("<CallOutcomeNotice />", () => {
  it("says the connection was lost, and returns to the chat the call was placed from", async () => {
    await dialLive(CALL);

    await dropCall();

    const notice = screen.getByRole("button", {
      name: `${LOST} Return to the conversation.`,
    });
    expect(notice.textContent).toBe(LOST);

    fireEvent.click(notice);

    expect(edges.route.mock.calls.map(([, target]) => target)).toEqual([
      expect.objectContaining({
        kind: "chat",
        epicId: CALL.epicId,
        chatId: CALL.chatId,
        hostId: CALL.hostId,
      }),
    ]);
  });

  it("takes the notice down when the next call starts", async () => {
    await dialLive(CALL);
    await dropCall();
    expect(screen.getByText(LOST)).not.toBeNull();
    world().mint.mockImplementation(() => Promise.resolve(okMint("vs2")));

    await dialLive(CALL);
    // Sonner dismisses over two frames: well short of a toast's own lifetime.
    await advance(500);

    // jsdom can keep the element after sonner has marked it removed.
    expect(
      document.querySelectorAll(
        '[data-sonner-toast]:not([data-removed="true"])',
      ),
    ).toHaveLength(0);
  });

  it("says nothing while a message box on screen shows the call", async () => {
    await dialLive(CALL);
    render(<BoxOnScreen />);

    await dropCall();

    expect(toasts()).toHaveLength(0);
  });

  it("says nothing when the person ends the call", async () => {
    await dialLive(CALL);

    await endCall();
    await settle();

    expect(toasts()).toHaveLength(0);
  });

  it("says a dial that was refused did not start", async () => {
    world().mint.mockImplementation(() =>
      Promise.resolve({ kind: "unavailable" }),
    );

    await dial(CALL);
    // The toast is published on a timer turn.
    await settle();

    expect([...toasts()].map((notice) => notice.textContent)).toEqual([
      "Call did not start. Try again in a moment.",
    ]);
  });

  it("opens Personal billing from the call notice even with a team selected", async () => {
    act(() => selectBillingAccount(atlas));
    await dialLive(CALL);
    world().mint.mockImplementation(() =>
      Promise.resolve({ kind: "credits-exhausted" }),
    );

    await renew();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Get credits" }));

    expect(edges.openLink.mock.calls).toEqual([
      ["https://auth.example.com/billing", "account", expect.anything()],
    ]);
  });

  it("waits for a raised surface to come down before it says so", async () => {
    await dialLive(CALL);
    expect(claimFullscreen(raised)).toBe(true);

    await dropCall();

    expect(toasts()).toHaveLength(0);

    act(() => releaseFullscreen(raised));
    await settle();

    expect(screen.getByText(LOST)).not.toBeNull();
  });

  it.each(BUYING_CASES)(
    "says on $name only what that place may about a call out of credits",
    async (buyingCase) => {
      notice.unmount();
      edges.openLink.mockResolvedValue(undefined);
      // The shell answers for its storefront from the first draw.
      Object.assign(world().runner, {
        appStorefront: enterBuyingCase(buyingCase),
      });
      mountNotice();
      await dialLive(CALL);
      world().mint.mockImplementation(() =>
        Promise.resolve({ kind: "credits-exhausted" }),
      );

      await renew();
      await settle();

      const back = screen.getByRole("button", {
        name: "Call ended: out of credits. Return to the conversation.",
      });
      expect(back.textContent).toBe("Call ended: out of credits.");
      const sentence = screen.queryByText("You can add credit on our website.");
      expect(sentence === null).toBe(buyingCase.offer !== "words");
      expect(
        screen.queryByRole("button", { name: "Get credits" }) === null,
      ).toBe(buyingCase.offer !== "link");
      if (buyingCase.offer === "nothing") {
        expect(toasts()[0].textContent).not.toMatch(SAYS_OF_BUYING);
      }
    },
  );

  it("does nothing at a press on the words beside the button on Android", async () => {
    notice.unmount();
    enterBuyingCase({
      name: "Android",
      offer: "words",
      platform: "android",
      website: false,
      country: null,
    });
    mountNotice();
    await dialLive(CALL);
    world().mint.mockImplementation(() =>
      Promise.resolve({ kind: "credits-exhausted" }),
    );
    await renew();
    await settle();
    const sentence = screen.getByText("You can add credit on our website.");
    expect(sentence.closest("button")).toBeNull();
    expect([...toasts()].map((drawn) => drawn.contains(sentence))).toEqual([
      true,
    ]);

    fireEvent.click(sentence);

    expect(edges.route).not.toHaveBeenCalled();
    expect(edges.openLink).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: /Return to the conversation/ }),
    );

    expect(edges.route).toHaveBeenCalledTimes(1);
  });
});
