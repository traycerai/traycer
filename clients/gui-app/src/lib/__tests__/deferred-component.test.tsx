import {
  Component as ReactComponent,
  Profiler,
  StrictMode,
  type ReactNode,
} from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferredComponent } from "@/lib/deferred-component";
import { setWebApp } from "@/lib/mobile-app";

interface HelloProps {
  readonly name: string;
}

function Hello({ name }: HelloProps): ReactNode {
  return <p>Hello {name}</p>;
}

/** Shows the error it caught, as the app's boundaries show theirs. */
class Boundary extends ReactComponent<
  { readonly children: ReactNode },
  { readonly error: Error | null }
> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  override render(): ReactNode {
    return this.state.error === null ? (
      this.props.children
    ) : (
      <p>Failed: {this.state.error.message}</p>
    );
  }
}

/** A load the test settles itself. */
function controlledLoad(): {
  readonly load: () => Promise<typeof Hello>;
  readonly resolve: () => void;
} {
  let resolve: (component: typeof Hello) => void = () => undefined;
  const pending = new Promise<typeof Hello>((res) => {
    resolve = res;
  });
  return {
    load: vi.fn(() => pending),
    resolve: () => {
      resolve(Hello);
    },
  };
}

describe("deferredComponent", () => {
  beforeEach(() => {
    // React reports a caught render error to the console.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("draws the loaded component in the first commit when its code is already here", async () => {
    const { Component, preload } = deferredComponent(
      () => Promise.resolve(Hello),
      null,
    );
    await preload();
    const commits = vi.fn();

    render(
      <Profiler id="first" onRender={commits}>
        <Component name="Ada" />
      </Profiler>,
    );

    expect(screen.getByText("Hello Ada")).toBeTruthy();
    expect(commits).toHaveBeenCalledTimes(1);
  });

  it("renders nothing until the load resolves, then the component", async () => {
    const controlled = controlledLoad();
    const { Component, preload } = deferredComponent(controlled.load, null);

    const { container } = render(<Component name="Ada" />);

    expect(container.innerHTML).toBe("");
    await act(async () => {
      controlled.resolve();
      await preload();
    });
    expect(screen.getByText("Hello Ada")).toBeTruthy();
  });

  it("tells a caller whether the code is here, and draws it again when that changes", async () => {
    const controlled = controlledLoad();
    const { preload, useLoaded } = deferredComponent(controlled.load, null);
    function Caller(): ReactNode {
      return <p>{useLoaded() ? "Here" : "Not yet"}</p>;
    }

    render(<Caller />);

    expect(screen.getByText("Not yet")).toBeTruthy();
    await act(async () => {
      controlled.resolve();
      await preload();
    });
    expect(screen.getByText("Here")).toBeTruthy();
  });

  it("throws a failed load to the nearest error boundary", async () => {
    const failure = new Error("chunk missing");
    const { Component, preload } = deferredComponent<HelloProps>(
      () => Promise.reject(failure),
      null,
    );

    render(
      <Boundary>
        <Component name="Ada" />
      </Boundary>,
    );
    await act(async () => {
      await preload().catch(() => undefined);
    });

    expect(screen.getByText("Failed: chunk missing")).toBeTruthy();
  });

  describe("timeout", () => {
    it("fails a load that never settles after 10 s in a built app", async () => {
      vi.stubEnv("DEV", false);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { Component } = deferredComponent<HelloProps>(
        () => new Promise(() => undefined),
        null,
      );
      render(
        <Boundary>
          <Component name="Ada" />
        </Boundary>,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(9_999);
      });
      expect(screen.queryByText(/Failed/)).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });

      expect(screen.getByText(/Failed: .*10000 ms/)).toBeTruthy();
    });

    it("keeps waiting when the device wakes with a timer long due", async () => {
      vi.stubEnv("DEV", false);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const controlled = controlledLoad();
      const { Component, preload } = deferredComponent(controlled.load, null);
      render(
        <Boundary>
          <Component name="Ada" />
        </Boundary>,
      );

      // Waking fires the timer that is pending, and no time passes for one
      // that it starts.
      await act(async () => {
        await vi.advanceTimersToNextTimerAsync();
      });
      expect(screen.queryByText(/Failed/)).toBeNull();

      await act(async () => {
        controlled.resolve();
        await preload();
      });
      expect(screen.getByText("Hello Ada")).toBeTruthy();
    });

    it("has no limit in the dev server", async () => {
      vi.stubEnv("DEV", true);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { Component } = deferredComponent<HelloProps>(
        () => new Promise(() => undefined),
        null,
      );
      const { container } = render(
        <Boundary>
          <Component name="Ada" />
        </Boundary>,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10 * 60_000);
      });

      expect(container.innerHTML).toBe("");
    });

    it("answers preload and a fresh mount once a slow load succeeds late", async () => {
      vi.stubEnv("DEV", false);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const controlled = controlledLoad();
      const { Component, preload } = deferredComponent(controlled.load, null);
      render(
        <Boundary>
          <Component name="Ada" />
        </Boundary>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(screen.getByText(/Failed/)).toBeTruthy();
      cleanup();

      // Nothing signals that the primitive has taken the late success in: poll
      // for what it shows, `preload()` no longer returning the rejected promise.
      await act(async () => {
        controlled.resolve();
        await vi.waitFor(async () => {
          await preload();
        });
      });
      render(
        <Boundary>
          <Component name="Grace" />
        </Boundary>,
      );

      await expect(preload()).resolves.toBeUndefined();
      expect(screen.getByText("Hello Grace")).toBeTruthy();
    });

    it("leaves no timeout behind once the load has succeeded", async () => {
      vi.stubEnv("DEV", false);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const timersBefore = vi.getTimerCount();
      const controlled = controlledLoad();
      const { Component, preload } = deferredComponent(controlled.load, null);
      render(
        <Boundary>
          <Component name="Ada" />
        </Boundary>,
      );

      await act(async () => {
        controlled.resolve();
        await preload();
      });

      expect(vi.getTimerCount()).toBe(timersBefore);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(screen.getByText("Hello Ada")).toBeTruthy();
    });
  });

  describe("preload", () => {
    it("returns the same promise on every call and loads once, even with a mounted component", async () => {
      const controlled = controlledLoad();
      const { Component, preload } = deferredComponent(controlled.load, null);
      render(<Component name="Ada" />);

      const first = preload();
      const second = preload();
      await act(async () => {
        controlled.resolve();
        await first;
      });

      expect(second).toBe(first);
      expect(controlled.load).toHaveBeenCalledTimes(1);
    });

    it("loads once for a component mounted under StrictMode, then draws it", async () => {
      const controlled = controlledLoad();
      const { Component, preload } = deferredComponent(controlled.load, null);
      render(
        <StrictMode>
          <Component name="Ada" />
        </StrictMode>,
      );

      await act(async () => {
        controlled.resolve();
        await preload();
      });

      expect(controlled.load).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Hello Ada")).toBeTruthy();
    });

    it("sends a load that throws at once to the boundary, without waiting for the timeout", async () => {
      vi.stubEnv("DEV", false);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const failure = new Error("could not start");
      const { Component, preload } = deferredComponent<HelloProps>(() => {
        throw failure;
      }, null);
      render(
        <Boundary>
          <Component name="Ada" />
        </Boundary>,
      );

      await act(async () => {
        await preload().catch(() => undefined);
      });

      expect(screen.getByText("Failed: could not start")).toBeTruthy();
      await expect(preload()).rejects.toBe(failure);
    });

    it("rejects when the load fails", async () => {
      const failure = new Error("chunk missing");
      const { preload } = deferredComponent<HelloProps>(
        () => Promise.reject(failure),
        null,
      );

      await expect(preload()).rejects.toBe(failure);
    });
  });

  describe("on the website", () => {
    afterEach(() => {
      setWebApp(false);
    });

    function Sign(): ReactNode {
      return <p>Loading sign</p>;
    }

    it.each([
      ["a part that names a sign", Sign, "Loading sign"],
      ["a part that names none", null, ""],
    ])(
      "waits for %s however slow the network is",
      async (_name, Pending, meanwhile) => {
        setWebApp(true);
        vi.stubEnv("DEV", false);
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const controlled = controlledLoad();
        const { Component, preload } = deferredComponent(
          controlled.load,
          Pending,
        );
        const { container } = render(
          <Boundary>
            <Component name="Ada" />
          </Boundary>,
        );

        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(container.textContent).toBe(meanwhile);

        await act(async () => {
          controlled.resolve();
          await preload();
        });
        expect(container.textContent).toBe("Hello Ada");
      },
    );

    it("throws a failed load to the error boundary", async () => {
      setWebApp(true);
      const { Component, preload } = deferredComponent<HelloProps>(
        () => Promise.reject(new Error("chunk gone")),
        Sign,
      );
      render(
        <Boundary>
          <Component name="Ada" />
        </Boundary>,
      );

      await act(async () => {
        await preload().catch(() => undefined);
      });

      expect(screen.getByText("Failed: chunk gone")).toBeTruthy();
    });

    it("shows no sign in an installed app", () => {
      const { Component } = deferredComponent(controlledLoad().load, Sign);

      const { container } = render(<Component name="Ada" />);

      expect(container.innerHTML).toBe("");
    });
  });

  describe("WhenLoaded", () => {
    it("starts no load, and draws the component once something else has", async () => {
      const controlled = controlledLoad();
      const { WhenLoaded, preload } = deferredComponent(controlled.load, null);

      const { container } = render(<WhenLoaded name="Ada" />);
      expect(container.innerHTML).toBe("");
      expect(controlled.load).not.toHaveBeenCalled();

      await act(async () => {
        const loading = preload();
        controlled.resolve();
        await loading;
      });

      expect(screen.getByText("Hello Ada")).toBeTruthy();
    });

    it("leaves a failed load to whoever needed the code", async () => {
      const { WhenLoaded, preload } = deferredComponent<HelloProps>(
        () => Promise.reject(new Error("chunk gone")),
        null,
      );
      const { container } = render(
        <Boundary>
          <WhenLoaded name="Ada" />
        </Boundary>,
      );

      await act(async () => {
        await preload().catch(() => undefined);
      });

      expect(container.innerHTML).toBe("");
    });
  });
});
