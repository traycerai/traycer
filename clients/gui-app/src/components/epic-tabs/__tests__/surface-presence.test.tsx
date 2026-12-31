import { cleanup, render } from "@testing-library/react";
import { useEffect, useLayoutEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PaneSurfaceActivityContext,
  useHeldPaneFocused,
  usePaneFocused,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  useSurfacePresence,
  type SurfacePresence,
} from "@/components/epic-tabs/surface-presence";
import { KeptSurface } from "./kept-surface-fixture";

/** What the readers did, in order. */
let log: string[] = [];
const draws = vi.fn<(reader: string) => void>();

beforeEach(() => {
  log = [];
  draws.mockClear();
});
afterEach(cleanup);

/** Logs each start and stop of a `during` and of a `whileAway`. */
function Reader(props: {
  readonly name: string;
  readonly active: boolean;
  readonly round: number;
}): ReactNode {
  const { name, active, round } = props;
  const presence = useSurfacePresence(active);
  draws(name);
  useEffect(
    () =>
      presence.during(() => {
        log.push(`${name} works ${String(round)}`);
        return () => log.push(`${name} stops ${String(round)}`);
      }),
    [name, presence, round],
  );
  useEffect(
    () =>
      presence.whileAway(() => {
        log.push(`${name} is away`);
        return () => log.push(`${name} is back`);
      }),
    [name, presence],
  );
  return null;
}

/** What the log gained since the last call. */
function news(): readonly string[] {
  const lines = log;
  log = [];
  return lines;
}

describe("useSurfacePresence", () => {
  it("starts and stops a reader's work with the surface, and draws nothing for it", () => {
    const reader = <Reader name="box" active round={1} />;
    const surface = (visible: boolean): ReactNode => (
      <KeptSurface visible={visible} focused={visible}>
        {reader}
      </KeptSurface>
    );
    const view = render(surface(true));
    expect(news()).toEqual(["box works 1"]);

    view.rerender(surface(false));
    expect(news()).toEqual(["box stops 1", "box is away"]);

    view.rerender(surface(true));
    expect(news()).toEqual(["box is back", "box works 1"]);
    expect(draws).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(news()).toEqual(["box stops 1"]);
  });

  it("starts nothing for a reader that mounts behind the screen, until the surface shows", () => {
    const surface = (visible: boolean): ReactNode => (
      <KeptSurface visible={visible} focused={visible}>
        <Reader name="box" active round={1} />
      </KeptSurface>
    );
    const view = render(surface(false));
    expect(news()).toEqual(["box is away"]);

    view.rerender(surface(true));
    expect(news()).toEqual(["box is back", "box works 1"]);
  });

  it("lets the surface that leaves go of its work before the one that arrives starts", () => {
    const first = <Reader name="first" active round={1} />;
    const second = <Reader name="second" active round={1} />;
    const switchedTo = (shown: "first" | "second"): ReactNode => (
      <>
        <KeptSurface visible={shown === "first"} focused={shown === "first"}>
          {first}
        </KeptSurface>
        <KeptSurface visible={shown === "second"} focused={shown === "second"}>
          {second}
        </KeptSurface>
      </>
    );
    const view = render(switchedTo("first"));
    news();

    view.rerender(switchedTo("second"));
    const forward = news();
    expect(forward.indexOf("first stops 1")).toBeLessThan(
      forward.indexOf("second works 1"),
    );

    view.rerender(switchedTo("first"));
    const back = news();
    expect(back.indexOf("second stops 1")).toBeLessThan(
      back.indexOf("first works 1"),
    );
  });

  it("returns its readers in the order they first joined, one whose work changed among them", () => {
    const surface = (visible: boolean, round: number): ReactNode => (
      <KeptSurface visible={visible} focused={visible}>
        <Reader name="editor" active round={round} />
        <Reader name="picker" active round={1} />
      </KeptSurface>
    );
    const view = render(surface(true, 1));
    view.rerender(surface(true, 2));
    view.rerender(surface(false, 2));
    news();

    view.rerender(surface(true, 2));
    expect(news().filter((line) => line.includes("works"))).toEqual([
      "editor works 2",
      "picker works 1",
    ]);
  });

  it("starts a reader that the return draws where React runs it, ahead of those it doesn't", () => {
    function LiveReader(): ReactNode {
      return <Reader name="edit" active={usePaneFocused()} round={1} />;
    }
    const box = <Reader name="box" active round={1} />;
    const edit = <LiveReader />;
    const surface = (visible: boolean, editing: boolean): ReactNode => (
      <KeptSurface visible={visible} focused={visible}>
        {editing ? edit : null}
        {box}
      </KeptSurface>
    );
    const view = render(surface(true, false));
    view.rerender(surface(true, true));
    view.rerender(surface(false, true));
    news();

    view.rerender(surface(true, true));
    expect(news().filter((line) => line.includes("works"))).toEqual([
      "edit works 1",
      "box works 1",
    ]);
  });

  it("does the newest work on a return, when a reader changed behind the screen", () => {
    const surface = (visible: boolean, round: number): ReactNode => (
      <KeptSurface visible={visible} focused={visible}>
        <Reader name="box" active round={round} />
      </KeptSurface>
    );
    const view = render(surface(true, 1));
    view.rerender(surface(false, 1));
    news();

    view.rerender(surface(false, 2));
    expect(news()).toEqual([]);

    view.rerender(surface(true, 2));
    expect(news()).toEqual(["box is back", "box works 2"]);
  });

  it("holds an inactive reader away on a surface that shows, and starts it once active", () => {
    const surface = (active: boolean): ReactNode => (
      <KeptSurface visible focused>
        <Reader name="box" active={active} round={1} />
      </KeptSurface>
    );
    const view = render(surface(false));
    expect(news()).toEqual(["box is away"]);

    view.rerender(surface(true));
    expect(news()).toEqual(["box is back", "box works 1"]);

    view.rerender(surface(false));
    expect(news()).toEqual(["box stops 1", "box is away"]);
  });

  it("works at once where no surface is kept", () => {
    const view = render(<Reader name="box" active round={1} />);
    expect(news()).toEqual(["box works 1"]);
    view.rerender(<Reader name="box" active={false} round={1} />);
    expect(news()).toEqual(["box stops 1", "box is away"]);
  });

  it("knows in the frame that shows the surface that it does", () => {
    const seen: boolean[] = [];
    let box: SurfacePresence | null = null;
    function Box(): ReactNode {
      const presence = useSurfacePresence(true);
      useLayoutEffect(() => {
        box = presence;
      }, [presence]);
      return null;
    }
    // Behind the surface in the tree, so its layout effect runs after.
    function AtLayout(props: { readonly visible: boolean }): ReactNode {
      useLayoutEffect(() => {
        if (box !== null) seen.push(box.isOnScreen());
      }, [props.visible]);
      return null;
    }
    const page = (visible: boolean): ReactNode => (
      <>
        <KeptSurface visible={visible} focused={visible}>
          <Box />
        </KeptSurface>
        <AtLayout visible={visible} />
      </>
    );
    const view = render(page(true));
    view.rerender(page(false));
    view.rerender(page(true));
    expect(seen).toEqual([true, false, true]);
  });
});

describe("useHeldPaneFocused", () => {
  function FocusReader(): ReactNode {
    draws("held");
    return <output>{useHeldPaneFocused() ? "focused" : "beside"}</output>;
  }
  function LiveReader(): ReactNode {
    return <samp>{usePaneFocused() ? "focused" : "beside"}</samp>;
  }

  it("keeps the last focus behind the screen, and is right in the draw that returns", () => {
    const readers = (
      <>
        <FocusReader />
        <LiveReader />
      </>
    );
    const surface = (visible: boolean, focused: boolean): ReactNode => (
      <KeptSurface visible={visible} focused={focused}>
        {readers}
      </KeptSurface>
    );
    const view = render(surface(true, true));
    const held = view.getByRole("status");
    const live = view.container.querySelector("samp");
    expect(held.textContent).toBe("focused");

    view.rerender(surface(false, false));
    expect(held.textContent).toBe("focused");
    expect(live?.textContent).toBe("beside");
    view.rerender(surface(true, true));
    expect(draws).toHaveBeenCalledTimes(1);

    // Back as the half of a split that has not the focus.
    view.rerender(surface(false, false));
    view.rerender(surface(true, false));
    expect(held.textContent).toBe("beside");
    expect(draws).toHaveBeenCalledTimes(2);
  });

  it("is the live focus where nothing is held", () => {
    const view = render(
      <PaneSurfaceActivityContext value={{ visible: true, focused: false }}>
        <FocusReader />
      </PaneSurfaceActivityContext>,
    );
    expect(view.getByRole("status").textContent).toBe("beside");
  });
});
