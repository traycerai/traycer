import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import {
  buildDirtyHandle,
  createReloadMenu,
} from "./window-reload-test-support";
import { WindowReloadProvider } from "../window-reload-provider";

function renderProvider(runnerHost: IRunnerHost) {
  return render(
    <RunnerHostProvider runnerHost={runnerHost}>
      <WindowReloadProvider>{null}</WindowReloadProvider>
    </RunnerHostProvider>,
  );
}

beforeEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
});

describe("WindowReloadProvider", () => {
  it("registers only after subscribing and withdraws before unsubscribing", () => {
    const menu = createReloadMenu();
    const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
    const view = renderProvider(runnerHost);

    expect(menu.operationOrder).toEqual(["subscribe", "ready"]);

    view.unmount();

    expect(menu.operationOrder).toEqual([
      "subscribe",
      "ready",
      "withdrawn",
      "unsubscribe",
    ]);
  });

  it("prompts before reloading a dirty window and keeps the work on Keep open", async () => {
    __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
      buildDirtyHandle("epic-reload"),
    );
    const menu = createReloadMenu();
    const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
    renderProvider(runnerHost);

    act(() => menu.emit("view.reload"));

    expect(
      await screen.findByText("You have unsynced changes."),
    ).not.toBeNull();
    expect(
      screen.getByText("They'll be discarded if you reload this window now."),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Keep open" })).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Reload anyway" }),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Keep open" }));

    expect(menu.reloadWindow).not.toHaveBeenCalled();
    expect(__getOpenEpicRegistryForTests().getUnsyncedEdits()).not.toHaveLength(
      0,
    );
    expect(screen.queryByText("You have unsynced changes.")).toBeNull();
  });

  it("reloads with the selected cache mode after confirmation and reloads a clean window immediately", async () => {
    __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
      buildDirtyHandle("epic-reload"),
    );
    const menu = createReloadMenu();
    const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
    renderProvider(runnerHost);

    act(() => menu.emit("view.forceReload"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Reload anyway" }),
    );
    expect(menu.reloadWindow).toHaveBeenCalledExactlyOnceWith(true);

    act(() => __getOpenEpicRegistryForTests().disposeAll());
    menu.reloadWindow.mockClear();
    act(() => menu.emit("view.reload"));

    expect(menu.reloadWindow).toHaveBeenCalledExactlyOnceWith(false);
    expect(screen.queryByText("You have unsynced changes.")).toBeNull();
  });
});
