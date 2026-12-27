import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  HostLifecycleSetResult,
  HostLifecycleView,
  IHostLifecycleHost,
  IRunnerHost,
} from "@traycer-clients/shared/platform/runner-host";
import { publishSettingsSurface } from "@/components/settings/__tests__/settings-surface-fixture";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import { HostStaysOnRow } from "@/components/settings/panels/host-stays-on-row";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

function view(overrides: Partial<HostLifecycleView>): HostLifecycleView {
  return {
    desired: { mode: "background", rev: 1, updatedBy: null, updatedAt: null },
    applied: {
      localHostCapability: "managed",
      supervisor: "enforcing",
      admittedAs: null,
    },
    pending: "none",
    ...overrides,
  };
}

function buildLifecycleHost(initial: HostLifecycleView): IHostLifecycleHost {
  return {
    get: () => Promise.resolve(initial),
    set: () =>
      Promise.resolve({
        kind: "applied",
        view: initial,
      } satisfies HostLifecycleSetResult),
    onChange: () => ({ dispose: () => undefined }),
    quit: null,
  };
}

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderLine(runnerHost: IRunnerHost | null): void {
  const tree: ReactNode =
    runnerHost === null ? (
      <HostStaysOnRow isLocalMachine sandbox={null} />
    ) : (
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostStaysOnRow isLocalMachine sandbox={null} />
      </RunnerHostProvider>
    );
  render(
    <QueryClientProvider client={makeQueryClient()}>
      {tree}
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  setSystemTabModalApi(null);
  useSettingsSearchStore.setState({
    pendingReveal: null,
    handoffPending: false,
  });
});

describe("<HostStaysOnRow /> for this computer", () => {
  it("renders the mode's promise text for a given mode", async () => {
    const host = buildLifecycleHost(
      view({
        desired: { mode: "linked", rev: 1, updatedBy: null, updatedAt: null },
      }),
    );
    renderLine(createFakeRunnerHost({ hostLifecycle: host }));

    const row = await screen.findByTestId("host-overview-stays-on");
    expect(row.textContent).toContain("Until you quit Traycer");
  });

  it("clicking it requests a reveal on general/general-host-lifecycle and navigates to general", async () => {
    const setSection = vi.fn();
    publishSettingsSurface(setSection);
    const host = buildLifecycleHost(
      view({
        desired: { mode: "ask", rev: 1, updatedBy: null, updatedAt: null },
      }),
    );
    renderLine(createFakeRunnerHost({ hostLifecycle: host }));

    const row = await screen.findByTestId("host-overview-stays-on");
    expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();

    fireEvent.click(within(row).getByRole("button"));

    expect(setSection).toHaveBeenCalledExactlyOnceWith("general");
    expect(useSettingsSearchStore.getState().pendingReveal).toMatchObject({
      section: "general",
      anchor: GENERAL.definitions.hostLifecycle.anchor,
      place: null,
    });
  });

  it("renders nothing when the desired mode is 'none'", async () => {
    const changeHandlers: Array<(next: HostLifecycleView) => void> = [];
    const host: IHostLifecycleHost = {
      get: () =>
        Promise.resolve(
          view({
            desired: {
              mode: "linked",
              rev: 1,
              updatedBy: null,
              updatedAt: null,
            },
          }),
        ),
      set: () =>
        Promise.resolve({
          kind: "applied",
          view: view({}),
        } satisfies HostLifecycleSetResult),
      onChange: (handler) => {
        changeHandlers.push(handler);
        return { dispose: () => undefined };
      },
      quit: null,
    };
    renderLine(createFakeRunnerHost({ hostLifecycle: host }));

    await screen.findByTestId("host-overview-stays-on");

    act(() => {
      for (const handler of changeHandlers) {
        handler(
          view({
            desired: { mode: "none", rev: 2, updatedBy: null, updatedAt: null },
          }),
        );
      }
    });

    await waitFor(() => {
      expect(screen.queryByTestId("host-overview-stays-on")).toBeNull();
    });
  });

  it("renders nothing for another computer, which does not say", async () => {
    const get = vi.fn(() => Promise.resolve(view({})));
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <RunnerHostProvider
          runnerHost={createFakeRunnerHost({
            hostLifecycle: { ...buildLifecycleHost(view({})), get },
          })}
        >
          <HostStaysOnRow isLocalMachine={false} sandbox={null} />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
    await act(() => Promise.resolve());
    expect(screen.queryByTestId("host-overview-stays-on")).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it("renders nothing when there is no lifecycle bridge", () => {
    renderLine(createFakeRunnerHost({ hostLifecycle: null }));
    expect(screen.queryByTestId("host-overview-stays-on")).toBeNull();
  });

  it("renders nothing while the view has not loaded yet (no data)", () => {
    const host: IHostLifecycleHost = {
      // Never resolves within this test - the query stays in its initial,
      // dataless state.
      get: () => new Promise(() => undefined),
      set: () =>
        Promise.resolve({
          kind: "applied",
          view: view({}),
        } satisfies HostLifecycleSetResult),
      onChange: () => ({ dispose: () => undefined }),
      quit: null,
    };
    renderLine(createFakeRunnerHost({ hostLifecycle: host }));
    expect(screen.queryByTestId("host-overview-stays-on")).toBeNull();
  });

  it("renders nothing with no runner host at all", () => {
    renderLine(null);
    expect(screen.queryByTestId("host-overview-stays-on")).toBeNull();
  });
});

// A host started in a terminal (`applied.admittedAs === "foreground"`)
// is not governed by the mode - the line must say so instead of the mode's
// ordinary promise, for every desired mode including "none" (which today
// renders no line at all).
describe("<HostStaysOnRow /> - foreground admission", () => {
  it("renders 'started in a terminal' when admittedAs is foreground, whatever the desired mode", async () => {
    const host = buildLifecycleHost(
      view({
        desired: {
          mode: "background",
          rev: 1,
          updatedBy: null,
          updatedAt: null,
        },
        applied: {
          localHostCapability: "managed",
          supervisor: "enforcing",
          admittedAs: "foreground",
        },
      }),
    );
    renderLine(createFakeRunnerHost({ hostLifecycle: host }));

    const row = await screen.findByTestId("host-overview-stays-on");
    expect(row.textContent).toContain("Started in a terminal");
  });

  it("renders 'started in a terminal' even when the desired mode is 'none'", async () => {
    const host = buildLifecycleHost(
      view({
        desired: { mode: "none", rev: 1, updatedBy: null, updatedAt: null },
        applied: {
          localHostCapability: "managed",
          supervisor: "enforcing",
          admittedAs: "foreground",
        },
      }),
    );
    renderLine(createFakeRunnerHost({ hostLifecycle: host }));

    const row = await screen.findByTestId("host-overview-stays-on");
    expect(row.textContent).toContain("Started in a terminal");
  });

  it("a pushed view that resolves to admittedAs: service switches back to the mode's ordinary promise", async () => {
    const changeHandlers: Array<(next: HostLifecycleView) => void> = [];
    const initial = view({
      desired: { mode: "background", rev: 1, updatedBy: null, updatedAt: null },
      applied: {
        localHostCapability: "managed",
        supervisor: "enforcing",
        admittedAs: "foreground",
      },
    });
    const host: IHostLifecycleHost = {
      get: () => Promise.resolve(initial),
      set: () =>
        Promise.resolve({
          kind: "applied",
          view: initial,
        } satisfies HostLifecycleSetResult),
      onChange: (handler) => {
        changeHandlers.push(handler);
        return { dispose: () => undefined };
      },
      quit: null,
    };
    renderLine(createFakeRunnerHost({ hostLifecycle: host }));

    const row = await screen.findByTestId("host-overview-stays-on");
    expect(row.textContent).toContain("Started in a terminal");

    act(() => {
      for (const handler of changeHandlers) {
        handler(
          view({
            desired: {
              mode: "background",
              rev: 2,
              updatedBy: null,
              updatedAt: null,
            },
            applied: {
              localHostCapability: "managed",
              supervisor: "enforcing",
              admittedAs: "service",
            },
          }),
        );
      }
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("host-overview-stays-on").textContent,
      ).toContain("After you quit Traycer");
    });
  });

  it("control: admittedAs null under background renders the ordinary promise", async () => {
    const host = buildLifecycleHost(
      view({
        desired: {
          mode: "background",
          rev: 1,
          updatedBy: null,
          updatedAt: null,
        },
        applied: {
          localHostCapability: "managed",
          supervisor: "enforcing",
          admittedAs: null,
        },
      }),
    );
    renderLine(createFakeRunnerHost({ hostLifecycle: host }));

    const row = await screen.findByTestId("host-overview-stays-on");
    expect(row.textContent).toContain("After you quit Traycer");
  });
});
