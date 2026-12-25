import type { ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferredView } from "@/components/deferred-view";

const captureMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/report-issue-error-capture", () => ({
  captureReportIssueError: captureMock,
}));

interface HelloProps {
  readonly name: string;
}

function Hello({ name }: HelloProps): ReactNode {
  return <p>Hello {name}</p>;
}

/** Loads the test settles itself, one for each attempt. */
function attempts() {
  const started: Array<{
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
  }> = [];
  const load = () =>
    new Promise<typeof Hello>((resolve, reject) => {
      started.push({ resolve: () => resolve(Hello), reject });
    });
  return { load, started };
}

async function settle(run: () => void): Promise<void> {
  await act(async () => {
    run();
    await Promise.resolve();
  });
}

describe("deferredView", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    captureMock.mockClear();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("draws the view in the first render once its code is here", async () => {
    const view = deferredView("Greeting", () => Promise.resolve(Hello));
    expect(view.isLoaded()).toBe(false);
    await view.preload();

    expect(view.isLoaded()).toBe(true);
    render(<view.Component name="Ada" />);
    expect(screen.getByText("Hello Ada")).toBeTruthy();
  });

  it("says that the view couldn't load, beside what is around it, and reports it once", async () => {
    const { load, started } = attempts();
    const view = deferredView("Greeting", load);
    const tree = (
      <main>
        <p>Around it</p>
        <view.Component name="Ada" />
      </main>
    );
    const { rerender } = render(tree);

    await settle(() => started[0].reject(new Error("file missing")));
    rerender(tree);

    expect(screen.getByRole("alert").textContent).toContain(
      "Greeting couldn't load.",
    );
    expect(screen.getByText("Around it")).toBeTruthy();
    expect(captureMock).toHaveBeenCalledTimes(1);
  });

  it("reports a failure once, however often the view that shows it mounts", async () => {
    const { load, started } = attempts();
    const view = deferredView("Greeting", load);
    render(<view.Component name="Ada" />);
    await settle(() => started[0].reject(new Error("file missing")));
    cleanup();

    render(<view.Component name="Ada" />);

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(captureMock).toHaveBeenCalledTimes(1);
  });

  it("loads again on Try again, and only then", async () => {
    const { load, started } = attempts();
    const view = deferredView("Greeting", load);
    const { rerender } = render(<view.Component name="Ada" />);
    await settle(() => started[0].reject(new Error("file missing")));
    rerender(<view.Component name="Grace" />);
    expect(started).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(started).toHaveLength(2);
    expect(screen.queryByRole("alert")).toBeNull();
    await settle(() => started[1].resolve());

    expect(screen.getByText("Hello Grace")).toBeTruthy();
  });

  it("offers to try again when the second load fails as well", async () => {
    const { load, started } = attempts();
    const view = deferredView("Greeting", load);
    render(<view.Component name="Ada" />);
    await settle(() => started[0].reject(new Error("file missing")));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle(() => started[1].reject(new Error("still missing")));

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle(() => started[2].resolve());

    expect(screen.getByText("Hello Ada")).toBeTruthy();
  });

  it("keeps waiting for the second load when the first, too slow, fails after it began", async () => {
    vi.stubEnv("DEV", false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { load, started } = attempts();
    const view = deferredView("Greeting", load);
    render(<view.Component name="Ada" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await settle(() => started[0].reject(new Error("gave up")));
    expect(screen.queryByRole("alert")).toBeNull();
    await settle(() => started[1].resolve());

    expect(screen.getByText("Hello Ada")).toBeTruthy();
  });

  it("takes whichever of two loads arrives first, and answers both", async () => {
    vi.stubEnv("DEV", false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { load, started } = attempts();
    const view = deferredView("Greeting", load);
    render(<view.Component name="Ada" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await settle(() => started[0].resolve());
    expect(screen.getByText("Hello Ada")).toBeTruthy();
    await settle(() => started[1].reject(new Error("too late to matter")));

    expect(screen.getByText("Hello Ada")).toBeTruthy();
    await expect(view.preload()).resolves.toBeUndefined();
  });

  it("throws an error of the loaded view itself, as any component does", async () => {
    const failing = deferredView("Greeting", () =>
      Promise.resolve((): ReactNode => {
        throw new Error("its own fault");
      }),
    );
    await failing.preload();

    expect(() => render(<failing.Component />)).toThrow("its own fault");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
