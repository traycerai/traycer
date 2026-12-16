import {
  Component as ReactComponent,
  Profiler,
  StrictMode,
  type ReactNode,
} from "react";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deferredComponent } from "@/lib/deferred-component";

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
    const { Component, preload } = deferredComponent(() =>
      Promise.resolve(Hello),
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
    const { Component, preload } = deferredComponent(controlled.load);

    const { container } = render(<Component name="Ada" />);

    expect(container.innerHTML).toBe("");
    await act(async () => {
      controlled.resolve();
      await preload();
    });
    expect(screen.getByText("Hello Ada")).toBeTruthy();
  });

  it("tells a hook whether the code is here, turning true once the load resolves", async () => {
    const controlled = controlledLoad();
    const { Component, preload, useLoaded } = deferredComponent(
      controlled.load,
    );
    render(<Component name="Ada" />);
    const { result } = renderHook(() => useLoaded());
    expect(result.current).toBe(false);

    await act(async () => {
      controlled.resolve();
      await preload();
    });

    expect(result.current).toBe(true);
  });

  it("throws a failed load to the nearest error boundary", async () => {
    const failure = new Error("chunk missing");
    const { Component, preload } = deferredComponent<HelloProps>(() =>
      Promise.reject(failure),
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

    it("has no limit in the dev server", async () => {
      vi.stubEnv("DEV", true);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { Component } = deferredComponent<HelloProps>(
        () => new Promise(() => undefined),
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
      const { Component, preload } = deferredComponent(controlled.load);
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
      const { Component, preload } = deferredComponent(controlled.load);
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

  /** Loads the test settles one by one, in the order they were started. */
  function settledLoads(): {
    readonly load: () => Promise<typeof Hello>;
    readonly resolve: (index: number) => void;
    readonly reject: (index: number, error: Error) => void;
  } {
    const attempts: {
      resolve: () => void;
      reject: (error: Error) => void;
    }[] = [];
    return {
      load: vi.fn(
        () =>
          new Promise<typeof Hello>((resolve, reject) => {
            attempts.push({
              resolve: () => {
                resolve(Hello);
              },
              reject,
            });
          }),
      ),
      resolve: (index) => {
        attempts[index].resolve();
      },
      reject: (index, error) => {
        attempts[index].reject(error);
      },
    };
  }

  describe("a retry after a failure", () => {
    it("renders as loading, not as the failure, and draws when the retry resolves", async () => {
      const loads = settledLoads();
      const { Component, preload } = deferredComponent(loads.load);
      const first = preload();
      const failed = expect(first).rejects.toThrow("chunk missing");
      loads.reject(0, new Error("chunk missing"));
      await failed;

      const retry = preload();
      const { container } = render(
        <Boundary>
          <Component name="Ada" />
        </Boundary>,
      );

      expect(container.innerHTML).toBe("");
      expect(screen.queryByText(/Failed/)).toBeNull();
      // The mounted component asked for a load and was given the retry's.
      expect(loads.load).toHaveBeenCalledTimes(2);
      await act(async () => {
        loads.resolve(1);
        await retry;
      });
      expect(screen.getByText("Hello Ada")).toBeTruthy();
      expect(loads.load).toHaveBeenCalledTimes(2);
    });
  });

  describe("overlapping load attempts in a built app", () => {
    /** Attempt A has timed out and attempt B has started. */
    async function aTimedOutAndBStarted() {
      vi.stubEnv("DEV", false);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const loads = settledLoads();
      const loaded = deferredComponent(loads.load);
      const a = loaded.preload();
      const aOutcome = expect(a).rejects.toThrow(/10000 ms/);
      await vi.advanceTimersByTimeAsync(10_000);
      await aOutcome;
      const b = loaded.preload();
      return { ...loaded, loads, b };
    }

    it.each([
      { how: "rejects", settleB: "reject" },
      { how: "times out", settleB: "timeout" },
    ])(
      "settles B's promise and keeps a mounted component drawing when A's code arrives late and B then $how",
      async ({ settleB }) => {
        const { Component, loads, b } = await aTimedOutAndBStarted();
        await act(async () => {
          loads.resolve(0);
          await Promise.resolve();
        });
        render(
          <Boundary>
            <Component name="Ada" />
          </Boundary>,
        );
        expect(screen.getByText("Hello Ada")).toBeTruthy();

        await act(async () => {
          if (settleB === "reject") loads.reject(1, new Error("late failure"));
          else await vi.advanceTimersByTimeAsync(10_000);
        });

        await expect(b).resolves.toBeUndefined();
        expect(screen.getByText("Hello Ada")).toBeTruthy();
        expect(screen.queryByText(/Failed/)).toBeNull();
      },
    );

    it("keeps B as the current attempt when A's load rejects late, and shows no failure until B fails", async () => {
      const { Component, preload, loads, b } = await aTimedOutAndBStarted();
      await act(async () => {
        loads.reject(0, new Error("late failure of A"));
        await Promise.resolve();
      });

      expect(preload()).toBe(b);
      expect(loads.load).toHaveBeenCalledTimes(2);
      render(
        <Boundary>
          <Component name="Ada" />
        </Boundary>,
      );
      expect(screen.queryByText(/Failed/)).toBeNull();

      const failed = expect(b).rejects.toThrow("B failed");
      await act(async () => {
        loads.reject(1, new Error("B failed"));
        await failed;
      });
      expect(screen.getByText("Failed: B failed")).toBeTruthy();
    });
  });

  describe("preload", () => {
    it("returns the same promise on every call and loads once, even with a mounted component", async () => {
      const controlled = controlledLoad();
      const { Component, preload } = deferredComponent(controlled.load);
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

    it("starts a new load on the next call after one failed, and a fresh mount draws once it resolves", async () => {
      const failure = new Error("chunk missing");
      const load = vi
        .fn<() => Promise<typeof Hello>>()
        .mockRejectedValueOnce(failure)
        .mockResolvedValueOnce(Hello);
      const { Component, preload } = deferredComponent(load);
      await expect(preload()).rejects.toBe(failure);
      expect(load).toHaveBeenCalledTimes(1);

      await act(async () => {
        await preload();
      });

      expect(load).toHaveBeenCalledTimes(2);
      render(
        <Boundary>
          <Component name="Ada" />
        </Boundary>,
      );
      expect(screen.getByText("Hello Ada")).toBeTruthy();
      await expect(preload()).resolves.toBeUndefined();
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("starts a new load on the next call after one timed out in a built app", async () => {
      vi.stubEnv("DEV", false);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const load = vi
        .fn<() => Promise<typeof Hello>>()
        .mockReturnValueOnce(new Promise(() => undefined))
        .mockResolvedValueOnce(Hello);
      const { Component, preload } = deferredComponent(load);
      const timedOut = preload();
      const outcome = expect(timedOut).rejects.toThrow(/10000 ms/);
      await vi.advanceTimersByTimeAsync(10_000);
      await outcome;

      await act(async () => {
        await preload();
      });

      expect(load).toHaveBeenCalledTimes(2);
      render(
        <Boundary>
          <Component name="Ada" />
        </Boundary>,
      );
      expect(screen.getByText("Hello Ada")).toBeTruthy();
    });

    it("loads once for a component mounted under StrictMode, then draws it", async () => {
      const controlled = controlledLoad();
      const { Component, preload } = deferredComponent(controlled.load);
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
      });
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
      const { preload } = deferredComponent<HelloProps>(() =>
        Promise.reject(failure),
      );

      await expect(preload()).rejects.toBe(failure);
    });
  });
});
