import {
  Component as ReactComponent,
  createElement,
  Profiler,
  type ComponentType,
  type ReactNode,
} from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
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
  readonly reject: (error: Error) => void;
} {
  let resolve: (component: typeof Hello) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const pending = new Promise<typeof Hello>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {
    load: vi.fn(() => pending),
    resolve: () => {
      resolve(Hello);
    },
    reject,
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
    const { Component } = deferredComponent(controlled.load);

    const { container } = render(<Component name="Ada" />);

    expect(container.innerHTML).toBe("");
    await act(async () => {
      controlled.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("Hello Ada")).toBeTruthy();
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

  describe("useLoaded", () => {
    function Frame({
      useLoaded,
    }: {
      readonly useLoaded: () => ComponentType<HelloProps> | null;
    }): ReactNode {
      const Loaded = useLoaded();
      return (
        <section>
          {Loaded === null ? "waiting" : createElement(Loaded, { name: "Ada" })}
        </section>
      );
    }

    it("returns null until the code arrives, then the component", async () => {
      const controlled = controlledLoad();
      const { useLoaded } = deferredComponent(controlled.load);

      render(<Frame useLoaded={useLoaded} />);

      expect(screen.getByText("waiting")).toBeTruthy();
      await act(async () => {
        controlled.resolve();
        await Promise.resolve();
      });
      expect(screen.getByText("Hello Ada")).toBeTruthy();
    });

    it("throws into the boundary when the load fails, rather than waiting for ever", async () => {
      const controlled = controlledLoad();
      const { useLoaded } = deferredComponent(controlled.load);

      render(
        <Boundary>
          <Frame useLoaded={useLoaded} />
        </Boundary>,
      );
      await act(async () => {
        controlled.reject(new Error("chunk missing"));
        await Promise.resolve();
      });

      expect(screen.getByText("Failed: chunk missing")).toBeTruthy();
    });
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

    it("renders the component for a mount after a slow load succeeds late", async () => {
      vi.stubEnv("DEV", false);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const controlled = controlledLoad();
      const { Component } = deferredComponent(controlled.load);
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

      await act(async () => {
        controlled.resolve();
        await Promise.resolve();
      });
      render(
        <Boundary>
          <Component name="Grace" />
        </Boundary>,
      );

      expect(screen.getByText("Hello Grace")).toBeTruthy();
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

    it("rejects when the load fails", async () => {
      const failure = new Error("chunk missing");
      const { preload } = deferredComponent<HelloProps>(() =>
        Promise.reject(failure),
      );

      await expect(preload()).rejects.toBe(failure);
    });
  });
});
