import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CourierCapsule } from "@/components/courier/courier-capsule";

/** What the page runs when it is idle, run by hand. */
const idle: Array<() => void> = [];

vi.mock("@/lib/when-idle", () => ({
  whenIdle: (run: () => void) => {
    idle.push(run);
    return () => undefined;
  },
}));

const drawn = vi.fn();

function Action(props: { readonly name: string }): ReactNode {
  drawn(props.name);
  return <button type="button">{props.name}</button>;
}

/** A row as a bot's conversation draws one: its actions inside its bubble. */
function Row(props: { readonly name: string }): ReactNode {
  const bubbleRef = useRef<HTMLDivElement>(null);
  return (
    <div data-courier-row-box="" data-testid={`row ${props.name}`}>
      <div data-courier-bubble-group="">
        <div ref={bubbleRef} data-courier-bubble-box="" tabIndex={-1}>
          {props.name}
          <CourierCapsule
            align="start"
            placement="side"
            dots={false}
            bubbleRef={bubbleRef}
          >
            <Action name={props.name} />
          </CourierCapsule>
        </div>
      </div>
    </div>
  );
}

function actions(): ReadonlyArray<string | null> {
  return screen.queryAllByRole("button").map((button) => button.textContent);
}

function pageIsIdle(): void {
  act(() => {
    idle.shift()?.();
  });
}

describe("a message's actions off a touch screen", () => {
  beforeEach(() => {
    idle.length = 0;
    drawn.mockClear();
    render(
      <>
        <Row name="one" />
        <Row name="two" />
        <Row name="three" />
      </>,
    );
  });
  afterEach(cleanup);

  it("are left out of the messages' own drawing and added one message at a time once the page is idle", () => {
    expect(drawn).not.toHaveBeenCalled();

    pageIsIdle();
    expect(actions()).toEqual(["one"]);
    pageIsIdle();
    expect(actions()).toEqual(["one", "two"]);
    pageIsIdle();
    expect(drawn.mock.calls).toEqual([["one"], ["two"], ["three"]]);
  });

  it("are there as the pointer comes onto the message, for that message alone", () => {
    fireEvent.mouseEnter(screen.getByTestId("row two"));
    expect(actions()).toEqual(["two"]);
  });

  it("are there as the message takes the focus", () => {
    act(() => {
      screen.getByText("three").focus();
    });
    expect(actions()).toEqual(["three"]);
  });

  it("are all there before Tab looks for the next control", () => {
    // Not wrapped in `act`: the browser moves the focus as the press returns.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    expect(actions()).toEqual(["one", "two", "three"]);
  });
});
