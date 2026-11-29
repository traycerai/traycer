import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { setMobileApp } from "@/lib/mobile-app";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import {
  buildDirtyHandle,
  createReloadMenu,
} from "./window-reload-test-support";
import { WindowReloadProvider } from "../window-reload-provider";

function renderProvider(runnerHost: IRunnerHost): void {
  render(
    <RunnerHostProvider runnerHost={runnerHost}>
      <WindowReloadProvider>{null}</WindowReloadProvider>
    </RunnerHostProvider>,
  );
}

function beforeUnloadEvent(): Event {
  return new Event("beforeunload", { cancelable: true });
}

function hasBeforeUnloadListener(
  calls: ReadonlyArray<readonly [string, unknown?][]>,
): boolean {
  return calls.some(([type]) => type === "beforeunload");
}

beforeEach(() => {
  setMobileApp(false);
  __getOpenEpicRegistryForTests().disposeAll();
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  setMobileApp(false);
  vi.restoreAllMocks();
});

describe("WindowReloadProvider browser unload protection", () => {
  it("adds the same beforeunload listener when dirty and removes it when clean", () => {
    const addListener = vi.spyOn(window, "addEventListener");
    const removeListener = vi.spyOn(window, "removeEventListener");
    renderProvider(createFakeRunnerHost({}));

    expect(hasBeforeUnloadListener(addListener.mock.calls)).toBe(false);

    act(() => {
      __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
        buildDirtyHandle("epic-reload"),
      );
    });

    const registration = addListener.mock.calls.find(
      ([type]) => type === "beforeunload",
    );
    const registeredListener = registration?.[1];
    expect(registeredListener).toBeTypeOf("function");

    const dirtyUnload = beforeUnloadEvent();
    act(() => {
      window.dispatchEvent(dirtyUnload);
    });
    expect(dirtyUnload.defaultPrevented).toBe(true);

    act(() => {
      __getOpenEpicRegistryForTests().disposeAll();
    });

    expect(
      removeListener.mock.calls.some(
        ([type, listener]) =>
          type === "beforeunload" && listener === registeredListener,
      ),
    ).toBe(true);
    const cleanUnload = beforeUnloadEvent();
    act(() => {
      window.dispatchEvent(cleanUnload);
    });
    expect(cleanUnload.defaultPrevented).toBe(false);
  });

  it("does not register the browser prompt in Electron", () => {
    const addListener = vi.spyOn(window, "addEventListener");
    __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
      buildDirtyHandle("epic-reload"),
    );
    const runnerHost = Object.assign(createFakeRunnerHost({}), {
      menu: createReloadMenu(),
    });
    renderProvider(runnerHost);

    expect(hasBeforeUnloadListener(addListener.mock.calls)).toBe(false);
    const unload = beforeUnloadEvent();
    act(() => {
      window.dispatchEvent(unload);
    });
    expect(unload.defaultPrevented).toBe(false);
  });

  it("does not register the browser prompt in the native mobile app", () => {
    const addListener = vi.spyOn(window, "addEventListener");
    setMobileApp(true);
    __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
      buildDirtyHandle("epic-reload"),
    );
    renderProvider(createFakeRunnerHost({}));

    expect(hasBeforeUnloadListener(addListener.mock.calls)).toBe(false);
    const unload = beforeUnloadEvent();
    act(() => {
      window.dispatchEvent(unload);
    });
    expect(unload.defaultPrevented).toBe(false);
  });
});
