import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactNode } from "react";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { AppErrorScreen } from "@/components/errors/app-error-screen";
import {
  getOpenEpicRegistry,
  __getOpenEpicRegistryForTests,
} from "@/lib/registries/epic-session-registry";
import { installWindowReloadDirtyPublisher } from "@/lib/windows/window-reload-dirty-publisher";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import {
  buildDirtyHandle,
  buildMutableDirtyHandle,
  createReloadMenu,
  holdTypedOpening,
} from "./window-reload-test-support";
import { WindowReloadProvider } from "../window-reload-provider";
import {
  clearOpeningSends,
  dropOpeningSend,
} from "@/stores/sandboxes/opening-send-store";

function renderProvider(runnerHost: IRunnerHost, children: ReactNode) {
  return render(
    <RunnerHostProvider runnerHost={runnerHost}>
      <WindowReloadProvider>{children}</WindowReloadProvider>
    </RunnerHostProvider>,
  );
}

beforeEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
});

afterEach(() => {
  cleanup();
  clearOpeningSends();
  __getOpenEpicRegistryForTests().disposeAll();
  vi.restoreAllMocks();
});

describe("WindowReloadProvider", () => {
  it("subscribes before advertising dialog availability and withdraws before unsubscribing", () => {
    const menu = createReloadMenu();
    const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
    const view = renderProvider(runnerHost, null);

    expect(menu.operationOrder).toEqual(["subscribe", "available"]);
    expect(menu.availabilityChanges).toEqual([true]);

    view.unmount();

    expect(menu.operationOrder).toEqual([
      "subscribe",
      "available",
      "unavailable",
      "unsubscribe",
    ]);
    expect(menu.availabilityChanges).toEqual([true, false]);
  });

  it("prompts before reloading a dirty window and keeps the work on Keep open", async () => {
    __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
      buildDirtyHandle("epic-reload"),
    );
    const menu = createReloadMenu();
    const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
    renderProvider(runnerHost, null);

    act(() => menu.emit("view.reload", "reload-request-a"));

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

    expect(menu.respondToWindowReload).toHaveBeenCalledExactlyOnceWith(
      "reload-request-a",
      "cancel",
    );
    expect(__getOpenEpicRegistryForTests().getUnsyncedEdits()).not.toHaveLength(
      0,
    );
    expect(screen.queryByText("You have unsynced changes.")).toBeNull();
  });

  it("prompts before reloading a window whose waiting message has text typed after it", async () => {
    holdTypedOpening();
    const menu = createReloadMenu();
    const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
    renderProvider(runnerHost, null);

    act(() => menu.emit("view.reload", "reload-opening"));

    expect(menu.respondToWindowReload).not.toHaveBeenCalled();
    expect(
      await screen.findByText("You have unsynced changes."),
    ).not.toBeNull();
  });

  it("reports the window dirty while text typed in an opening is held", () => {
    const registry = getOpenEpicRegistry();
    const subscribe = registry.subscribe.bind(registry);
    const publisherCleanups: Array<() => void> = [];
    vi.spyOn(registry, "subscribe").mockImplementation((listener) => {
      const cleanup = subscribe(listener);
      publisherCleanups.push(cleanup);
      return cleanup;
    });
    const publishedValues: boolean[] = [];
    try {
      installWindowReloadDirtyPublisher((dirty) => publishedValues.push(dirty));

      const chatId = holdTypedOpening();
      expect(publishedValues).toEqual([false, true]);

      dropOpeningSend(chatId);
      expect(publishedValues).toEqual([false, true, false]);
    } finally {
      for (const cleanup of publisherCleanups) cleanup();
    }
  });

  it.each(["view.reload", "view.forceReload"] as const)(
    "confirms the renderer reload request for $command",
    async (command) => {
      __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
        buildDirtyHandle("epic-reload"),
      );
      const menu = createReloadMenu();
      const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
      renderProvider(runnerHost, null);

      act(() => menu.emit(command, "reload-request-b"));
      fireEvent.click(
        await screen.findByRole("button", { name: "Reload anyway" }),
      );

      expect(menu.respondToWindowReload).toHaveBeenCalledExactlyOnceWith(
        "reload-request-b",
        "confirm",
      );
      expect(menu.requestWindowReload).not.toHaveBeenCalled();
    },
  );

  it("dismisses an in-app prompt when main takes over with a native prompt", async () => {
    __getOpenEpicRegistryForTests().acquire("epic-reload", () =>
      buildDirtyHandle("epic-reload"),
    );
    const menu = createReloadMenu();
    const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
    renderProvider(runnerHost, null);

    act(() => menu.emit("view.reload", "reload-request-c"));
    expect(
      await screen.findByText("You have unsynced changes."),
    ).not.toBeNull();

    act(() => menu.emit("view.cancelReload", "reload-request-c"));

    expect(screen.queryByText("You have unsynced changes.")).toBeNull();
    expect(menu.respondToWindowReload).not.toHaveBeenCalled();
    expect(__getOpenEpicRegistryForTests().getUnsyncedEdits()).not.toHaveLength(
      0,
    );
  });

  it("sends AppErrorScreen Refresh to the main-process reload request", () => {
    __getOpenEpicRegistryForTests().acquire("epic-error-refresh", () =>
      buildDirtyHandle("epic-error-refresh"),
    );
    const menu = createReloadMenu();
    const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
    const onRefresh = vi.fn();
    renderProvider(
      runnerHost,
      <AppErrorScreen
        error={new Error("render failed")}
        capture={null}
        onRefresh={onRefresh}
        onReturnToStart={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /refresh window/i }));

    expect(menu.requestWindowReload).toHaveBeenCalledExactlyOnceWith(false);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(__getOpenEpicRegistryForTests().getUnsyncedEdits()).not.toHaveLength(
      0,
    );
  });

  it("keeps the module dirty publisher active after the provider unmounts", () => {
    const registry = getOpenEpicRegistry();
    const subscribe = registry.subscribe.bind(registry);
    const publisherCleanups: Array<() => void> = [];
    vi.spyOn(registry, "subscribe").mockImplementation((listener) => {
      const cleanup = subscribe(listener);
      publisherCleanups.push(cleanup);
      return cleanup;
    });
    const publishedValues: boolean[] = [];
    try {
      installWindowReloadDirtyPublisher((dirty) => publishedValues.push(dirty));
      expect(publishedValues).toEqual([false]);

      const mutableHandle = buildMutableDirtyHandle("epic-reload");
      registry.acquire("epic-reload", () => mutableHandle.handle);
      expect(publishedValues).toEqual([false]);

      const menu = createReloadMenu();
      const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
      const view = renderProvider(runnerHost, null);
      view.unmount();

      act(() => mutableHandle.setDirty(true));
      expect(publishedValues).toEqual([false, true]);

      act(() => mutableHandle.setDirty(false));
      expect(publishedValues).toEqual([false, true, false]);
    } finally {
      for (const cleanup of publisherCleanups) cleanup();
    }
  });

  it("confirms a clean reload synchronously without awaiting the journal flush", () => {
    const registry = __getOpenEpicRegistryForTests();
    const flushSpy = vi.spyOn(registry, "flushHeldBodyJournal");
    const menu = createReloadMenu();
    const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
    renderProvider(runnerHost, null);

    act(() => menu.emit("view.reload", "reload-clean"));

    expect(menu.respondToWindowReload).toHaveBeenCalledExactlyOnceWith(
      "reload-clean",
      "confirm",
    );
    expect(flushSpy).not.toHaveBeenCalled();
    expect(screen.queryByText("You have unsynced changes.")).toBeNull();
  });

  it("awaits heldBodyJournal flush on a dirty reload and confirms silently if the flush clears edits", async () => {
    const registry = __getOpenEpicRegistryForTests();
    const mutable = buildMutableDirtyHandle("epic-journaled");
    registry.acquire("epic-journaled", () => mutable.handle);
    mutable.setDirty(true);

    const flushDeferred = Promise.withResolvers<void>();
    vi.spyOn(registry, "flushHeldBodyJournal").mockImplementation(
      () => flushDeferred.promise,
    );
    const menu = createReloadMenu();
    const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
    renderProvider(runnerHost, null);

    act(() => menu.emit("view.reload", "reload-flushing"));
    expect(menu.respondToWindowReload).not.toHaveBeenCalled();
    expect(screen.queryByText("You have unsynced changes.")).toBeNull();

    await act(async () => {
      mutable.setDirty(false);
      flushDeferred.resolve();
      await flushDeferred.promise;
    });

    expect(menu.respondToWindowReload).toHaveBeenCalledExactlyOnceWith(
      "reload-flushing",
      "confirm",
    );
    expect(screen.queryByText("You have unsynced changes.")).toBeNull();
  });

  it.each(["cancelReload", "unmount"] as const)(
    "drops stale reload response when %s happens mid-flush",
    async (interruption) => {
      const registry = __getOpenEpicRegistryForTests();
      registry.acquire("epic-race", () => buildDirtyHandle("epic-race"));
      const flushDeferred = Promise.withResolvers<void>();
      vi.spyOn(registry, "flushHeldBodyJournal").mockImplementation(
        () => flushDeferred.promise,
      );
      const menu = createReloadMenu();
      const runnerHost = Object.assign(createFakeRunnerHost({}), { menu });
      const view = renderProvider(runnerHost, null);

      act(() => menu.emit("view.reload", "reload-interrupted"));
      if (interruption === "cancelReload") {
        act(() => menu.emit("view.cancelReload", "reload-interrupted"));
      } else {
        view.unmount();
      }

      await act(async () => {
        flushDeferred.resolve();
        await flushDeferred.promise;
      });

      expect(menu.respondToWindowReload).not.toHaveBeenCalled();
      expect(screen.queryByText("You have unsynced changes.")).toBeNull();
    },
  );

  it("ignores a second error-screen Refresh click while the first journal flush is pending even after dirty work clears", async () => {
    const registry = __getOpenEpicRegistryForTests();
    const mutable = buildMutableDirtyHandle("epic-error-double");
    registry.acquire("epic-error-double", () => mutable.handle);
    mutable.setDirty(true);

    const flushDeferred = Promise.withResolvers<void>();
    vi.spyOn(registry, "flushHeldBodyJournal").mockImplementation(
      () => flushDeferred.promise,
    );
    const onRefresh = vi.fn();
    render(
      <AppErrorScreen
        error={new Error("render failed")}
        capture={null}
        onRefresh={onRefresh}
        onReturnToStart={() => undefined}
      />,
    );

    const refreshButton = screen.getByRole("button", {
      name: /refresh window/i,
    });
    // First click starts the bounded journal flush.
    fireEvent.click(refreshButton);
    expect(onRefresh).not.toHaveBeenCalled();

    // Dirty work clears while the first flush is still pending; a second click
    // must not trigger an immediate reload followed by a second reload on settle.
    act(() => mutable.setDirty(false));
    fireEvent.click(refreshButton);
    expect(onRefresh).not.toHaveBeenCalled();

    await act(async () => {
      flushDeferred.resolve();
      await flushDeferred.promise;
    });

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
