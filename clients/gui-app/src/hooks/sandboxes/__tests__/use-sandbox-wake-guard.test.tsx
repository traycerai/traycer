import "../../../../__tests__/test-browser-apis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { SandboxWakeOffer } from "@/components/sandboxes/sandbox-wake-offer";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { usePaidStartGuard } from "@/hooks/sandboxes/use-sandbox-wake-guard";
import {
  sandboxWakeCost,
  type SandboxWakeSubject,
} from "@/lib/sandboxes/sandbox-wake-cost";

const PRICED = sandboxSummaryFixture({ id: "sbx_1" });
const UNPRICED = sandboxSummaryFixture({ id: "sbx_1", priceMcPerHour: null });
const REPRICED = sandboxSummaryFixture({
  id: "sbx_1",
  priceMcPerHour: { awakeMc: 240, suspendedMc: 4, stoppedMc: 2 },
});

function WakeButton(props: {
  readonly sandbox: SandboxWakeSubject;
  readonly priceOnScreen: boolean;
  readonly onWake: () => void;
}): ReactNode {
  const guard = usePaidStartGuard(
    sandboxWakeCost(props.sandbox, { kind: "personal" }),
    props.priceOnScreen,
  );
  return (
    <>
      <button
        type="button"
        {...guard.presses}
        onClick={() => {
          if (guard.admits()) props.onWake();
        }}
      >
        Start
      </button>
      <SandboxWakeOffer offer={guard.offer} />
    </>
  );
}

function mount(sandbox: SandboxWakeSubject, priceOnScreen: boolean) {
  const onWake = vi.fn<() => void>();
  const view = render(
    <WakeButton
      sandbox={sandbox}
      priceOnScreen={priceOnScreen}
      onWake={onWake}
    />,
  );
  return {
    onWake,
    reprice: (next: SandboxWakeSubject): void =>
      view.rerender(
        <WakeButton
          sandbox={next}
          priceOnScreen={priceOnScreen}
          onWake={onWake}
        />,
      ),
  };
}

function start(): HTMLElement {
  return screen.getByRole("button", { name: "Start" });
}

function offerText(): string | null {
  return screen.queryByTestId("sandbox-wake-offer")?.textContent ?? null;
}

/** Past the half second an offer takes to count. */
function seeOffer(): void {
  vi.setSystemTime(Date.now() + 501);
}

const desktopWidth = window.innerWidth;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.innerWidth = desktopWidth;
});

/** An editor beside its Send, under `boxPresses`. */
function SendBox(props: { readonly onWake: () => void }): ReactNode {
  const guard = usePaidStartGuard(
    sandboxWakeCost(UNPRICED, { kind: "personal" }),
    false,
  );
  return (
    <div {...guard.boxPresses}>
      <textarea aria-label="Message" />
      <button
        type="button"
        onClick={() => {
          if (guard.admits()) props.onWake();
        }}
      >
        Start
      </button>
      <SandboxWakeOffer offer={guard.offer} />
    </div>
  );
}

function editor(): HTMLElement {
  return screen.getByRole("textbox", { name: "Message" });
}

describe("usePaidStartGuard", () => {
  it("shows an unseen price on the first press and wakes on a later one", () => {
    const { onWake } = mount(PRICED, false);
    expect(offerText()).toBeNull();

    fireEvent.click(start());
    expect(onWake).not.toHaveBeenCalled();
    expect(offerText()).toContain("an hour while awake");
    expect(offerText()).toContain("Press again to start at this price.");

    seeOffer();
    fireEvent.click(start());
    expect(onWake).toHaveBeenCalledTimes(1);
  });

  it("wakes on one press where the price is already on screen", () => {
    const { onWake } = mount(PRICED, true);
    fireEvent.pointerDown(start());
    fireEvent.click(start());
    expect(onWake).toHaveBeenCalledTimes(1);
  });

  it("asks before a wake whose price is not known, even beside a price line", () => {
    const { onWake } = mount(UNPRICED, true);

    fireEvent.click(start());
    expect(onWake).not.toHaveBeenCalled();
    expect(offerText()).toContain("Its price isn't known here.");
    expect(offerText()).toContain("Press again to start it anyway.");

    seeOffer();
    fireEvent.click(start());
    expect(onWake).toHaveBeenCalledTimes(1);
  });

  it.each(["pointer", "keyboard"])(
    "starts nothing when the price changes during a %s press",
    (input) => {
      const { onWake, reprice } = mount(PRICED, true);
      if (input === "pointer") fireEvent.pointerDown(start());
      else fireEvent.keyDown(start(), { key: "Enter" });

      reprice(REPRICED);
      seeOffer();
      fireEvent.click(start());

      expect(onWake).not.toHaveBeenCalled();
      expect(offerText()).toContain("Press again");
    },
  );

  it("starts nothing on the second click of a double click", () => {
    const { onWake } = mount(PRICED, false);
    fireEvent.pointerDown(start());
    fireEvent.click(start());
    fireEvent.pointerDown(start());
    fireEvent.click(start(), { detail: 2 });
    expect(onWake).not.toHaveBeenCalled();
    expect(offerText()).not.toBeNull();
  });

  it("starts nothing while Enter is held down", () => {
    const { onWake } = mount(PRICED, false);
    fireEvent.keyDown(start(), { key: "Enter" });
    fireEvent.click(start());
    seeOffer();

    // A cancelled keydown is what stops the browser's repeat clicks.
    expect(fireEvent.keyDown(start(), { key: "Enter", repeat: true })).toBe(
      false,
    );
    expect(onWake).not.toHaveBeenCalled();
  });

  it("wakes a free personal Automations pod on one press", () => {
    const { onWake } = mount(
      sandboxSummaryFixture({ kind: "automation", priceMcPerHour: null }),
      false,
    );
    fireEvent.click(start());
    expect(onWake).toHaveBeenCalledTimes(1);
    expect(offerText()).toBeNull();
  });

  it("wakes on one press in the phone layout", () => {
    window.innerWidth = 390;
    const { onWake } = mount(PRICED, false);
    fireEvent.click(start());
    expect(onWake).toHaveBeenCalledTimes(1);
  });

  it("gives a price that changes under its offer half a second before a press answers it", () => {
    const { onWake, reprice } = mount(PRICED, false);
    fireEvent.click(start());
    seeOffer();

    reprice(REPRICED);
    vi.setSystemTime(Date.now() + 100);
    fireEvent.pointerDown(start());
    fireEvent.click(start());
    expect(onWake).not.toHaveBeenCalled();

    seeOffer();
    fireEvent.pointerDown(start());
    fireEvent.click(start());
    expect(onWake).toHaveBeenCalledTimes(1);
  });

  it("leaves a Space held in the box's editor alone", () => {
    const onWake = vi.fn<() => void>();
    render(<SendBox onWake={onWake} />);
    fireEvent.click(start());

    // Before the offer counts: a press begun here would answer nothing.
    expect(fireEvent.keyDown(editor(), { key: " ", repeat: true })).toBe(true);
    seeOffer();
    fireEvent.click(start());

    expect(onWake).toHaveBeenCalledTimes(1);
  });

  it("answers no offer with an Enter the editor repeats", () => {
    const onWake = vi.fn<() => void>();
    render(<SendBox onWake={onWake} />);
    fireEvent.click(start());
    seeOffer();

    fireEvent.keyDown(editor(), { key: "Enter", repeat: true });
    fireEvent.click(start());

    expect(onWake).not.toHaveBeenCalled();
  });
});
