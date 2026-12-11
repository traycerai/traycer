import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  CourierBotReactionCallLine,
  CourierBotReactionMark,
  CourierPersonReactionMarks,
  CourierReactionPicker,
} from "@/components/courier/courier-reaction-marks";
import { PERSON_REACTION_EMOJI } from "@traycer/protocol/host/courier/person-reaction";
import { COURIER_REACTION_EMOJI } from "@/components/courier/courier-reactions";

/**
 * The reaction marks under a bubble, and the picker in a bot bubble's action
 * line. A mark's name is in the page for a screen reader; the person's own is
 * a button that takes it back where they may write, a picture where they may
 * not; everyone else's is a picture.
 */

afterEach(() => {
  cleanup();
});

describe("CourierBotReactionMark", () => {
  it("names the bot's reaction for a screen reader", () => {
    render(<CourierBotReactionMark emoji="👍" botName="Release helper" />);

    const mark = screen.getByRole("img", {
      name: "Release helper reacted with thumbs up",
    });
    expect(mark.textContent).toBe("👍");
  });

  it("draws nothing, and takes no room, without a reaction", () => {
    const { container } = render(
      <CourierBotReactionMark emoji={null} botName="Release helper" />,
    );

    expect(container.firstChild).toBeNull();
  });
});

describe("CourierBotReactionCallLine", () => {
  it("says what the bot reacted with, and that it took a reaction back", () => {
    const { rerender } = render(<CourierBotReactionCallLine emoji="👍" />);
    expect(screen.getByTestId("courier-reaction-line").textContent).toContain(
      "Reacted to your message with",
    );

    rerender(<CourierBotReactionCallLine emoji={null} />);
    expect(screen.getByTestId("courier-reaction-line").textContent).toBe(
      "Took back its reaction to your message",
    );
  });

  it("draws nothing for an emoji outside the six, and names it nowhere", () => {
    const { container } = render(<CourierBotReactionCallLine emoji="🦄" />);

    expect(container.firstChild).toBeNull();
    expect(document.body.textContent).not.toContain("🦄");
  });
});

describe("CourierPersonReactionMarks", () => {
  it("makes the person's own reaction a button that takes it back", () => {
    const onRemove = vi.fn();
    render(
      <CourierPersonReactionMarks own="❤️" others={[]} onRemove={onRemove} />,
    );

    const mark = screen.getByRole("button", {
      name: "You reacted with heart. Remove",
    });
    fireEvent.click(mark);

    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("draws the person's own reaction as a picture where they may not write", () => {
    render(<CourierPersonReactionMarks own="❤️" others={[]} onRemove={null} />);

    expect(
      screen.getByRole("img", { name: "You reacted with heart" }),
    ).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("draws everyone else's as pictures, each named", () => {
    render(
      <CourierPersonReactionMarks
        own={null}
        others={["👀", "🎉"]}
        onRemove={null}
      />,
    );

    const pictures = screen.getAllByRole("img");
    expect(pictures.map((each) => each.getAttribute("aria-label"))).toEqual([
      "Someone reacted with eyes",
      "Someone reacted with party popper",
    ]);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("puts the person's own first, then the others'", () => {
    render(
      <CourierPersonReactionMarks
        own="✅"
        others={["😄"]}
        onRemove={() => undefined}
      />,
    );

    const group = screen.getByTestId("courier-person-reactions");
    expect(
      Array.from(group.children).map((child) =>
        child.getAttribute("aria-label"),
      ),
    ).toEqual([
      "You reacted with check mark. Remove",
      "Someone reacted with smile",
    ]);
  });

  it("draws nothing, and takes no room, without a reaction", () => {
    const { container } = render(
      <CourierPersonReactionMarks
        own={null}
        others={[]}
        onRemove={() => undefined}
      />,
    );

    expect(container.firstChild).toBeNull();
  });
});

function openPicker(): void {
  // Radix's DropdownMenuTrigger opens on pointerdown, not the click event.
  fireEvent.pointerDown(screen.getByRole("button", { name: "React" }), {
    button: 0,
  });
}

function renderPicker(
  current: Parameters<typeof CourierReactionPicker>[0]["current"],
  onPick: Parameters<typeof CourierReactionPicker>[0]["onPick"],
): void {
  render(
    <TooltipProvider>
      <CourierReactionPicker current={current} onPick={onPick} />
    </TooltipProvider>,
  );
  openPicker();
}

const NAMES = [
  "Thumbs up",
  "Eyes",
  "Check mark",
  "Party popper",
  "Heart",
  "Smile",
];

describe("CourierReactionPicker", () => {
  it("lists the six reactions as radio items, each named", () => {
    renderPicker(null, vi.fn());

    const items = screen.getAllByRole("menuitemradio");
    expect(items).toHaveLength(6);
    expect(items.map((item) => item.textContent)).toEqual(
      COURIER_REACTION_EMOJI.map((emoji, index) => `${emoji}${NAMES[index]}`),
    );
    for (const name of NAMES) {
      expect(
        screen.getByRole("menuitemradio", { name: new RegExp(name, "u") }),
      ).not.toBeNull();
    }
  });

  it("offers exactly the six a reaction is written with, in order", () => {
    renderPicker(null, vi.fn());

    expect(COURIER_REACTION_EMOJI).toEqual(PERSON_REACTION_EMOJI);
    expect(
      screen
        .getAllByTestId("courier-reaction-choice")
        .map((item) => item.querySelector("span[aria-hidden]")?.textContent),
    ).toEqual([...PERSON_REACTION_EMOJI]);
  });

  it("marks none checked, and offers no Remove, with no current reaction", () => {
    renderPicker(null, vi.fn());

    for (const item of screen.getAllByRole("menuitemradio")) {
      expect(item.getAttribute("aria-checked")).toBe("false");
    }
    expect(screen.queryByText("Remove reaction")).toBeNull();
  });

  it("marks the current reaction checked, and only it", () => {
    renderPicker("🎉", vi.fn());

    const checked = screen
      .getAllByRole("menuitemradio")
      .filter((item) => item.getAttribute("aria-checked") === "true");
    expect(checked.map((item) => item.textContent)).toEqual(["🎉Party popper"]);
  });

  it("picks another reaction with onPick(emoji)", () => {
    const onPick = vi.fn();
    renderPicker("🎉", onPick);

    fireEvent.click(screen.getByRole("menuitemradio", { name: /Heart/u }));

    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("❤️");
  });

  it("does not pick the reaction that is already current", () => {
    const onPick = vi.fn();
    renderPicker("🎉", onPick);

    fireEvent.click(
      screen.getByRole("menuitemradio", { name: /Party popper/u }),
    );

    expect(onPick).not.toHaveBeenCalled();
  });

  it("offers Remove reaction only with a current one, and takes it back with onPick(null)", () => {
    const onPick = vi.fn();
    renderPicker("👍", onPick);

    fireEvent.click(screen.getByRole("menuitem", { name: "Remove reaction" }));

    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(null);
  });
});
