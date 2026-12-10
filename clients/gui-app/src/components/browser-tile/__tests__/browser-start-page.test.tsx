import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";

const mocks = vi.hoisted(() => ({
  requestWithSignal: vi.fn((method: string) => {
    if (method !== "resources.listLocalServers") {
      return Promise.reject(new Error(`unexpected method ${method}`));
    }
    return Promise.resolve({
      servers: [{ port: 5173, processName: "vite", pid: 1 }],
    });
  }),
}));

// A real client would carry a transport. This one carries exactly what the
// query calls, so "the device was asked" is an observation and not a mock's
// opinion about `enabled`.
const CLIENT = {
  requestWithSignal: mocks.requestWithSignal,
  request: mocks.requestWithSignal,
  requestWithResponseTimeout: mocks.requestWithSignal,
  getActiveHostId: () => "host-a",
};

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => CLIENT,
  useHostDirectoryEntryForHostId: () => ({ kind: "local" }),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({ canExecute: true, hostId: "host-a" }),
}));

import { BrowserStartPage } from "../browser-start-page";

const SCOPE: HostResourceScope = { kind: "independent" };

let queryClient = new QueryClient();

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function startPage(visible: boolean): ReactNode {
  return (
    <BrowserStartPage
      scope={SCOPE}
      hostId="host-a"
      browserRunsOnHost
      visible={visible}
      onNavigate={() => undefined}
    />
  );
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  mocks.requestWithSignal.mockClear();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

/**
 * The start page POLLS, and every surface that hosts it keeps its tabs mounted
 * while they are inactive, while the panel is collapsed, and while the pane is
 * backgrounded. A blank tab is also what the Start Page panel opens by default,
 * so a retained one is the common case rather than a corner.
 */
describe("<BrowserStartPage /> visibility gate", () => {
  it("asks the device for nothing while the tile is off screen", async () => {
    vi.useFakeTimers();
    try {
      render(<Wrapper>{startPage(false)}</Wrapper>);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_001);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(mocks.requestWithSignal).not.toHaveBeenCalled();
    expect(screen.queryByText("vite")).toBeNull();
  });

  it("asks, and shows what it finds, once the tile is on screen", async () => {
    const view = render(<Wrapper>{startPage(false)}</Wrapper>);
    expect(mocks.requestWithSignal).not.toHaveBeenCalled();

    view.rerender(<Wrapper>{startPage(true)}</Wrapper>);

    expect(await screen.findByText("vite")).toBeTruthy();
    expect(mocks.requestWithSignal).toHaveBeenCalled();
  });
});

/**
 * The empty state names where to go start a server, and the two scopes are
 * different places. The same surface fills the canvas tile (an epic's servers)
 * and the Start Page panel (that DEVICE's servers), where there is no epic to
 * point at.
 */
describe("<BrowserStartPage /> empty state names the right scope", () => {
  function emptyStartPage(scope: HostResourceScope): ReactNode {
    return (
      <BrowserStartPage
        scope={scope}
        hostId="host-a"
        browserRunsOnHost
        visible
        onNavigate={() => undefined}
      />
    );
  }

  beforeEach(() => {
    mocks.requestWithSignal.mockImplementation(() =>
      Promise.resolve({ servers: [] }),
    );
  });

  it("points at the device, not an epic, on an independent Start Page", async () => {
    render(<Wrapper>{emptyStartPage({ kind: "independent" })}</Wrapper>);
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain(
        "Start one in a terminal here",
      );
    });
    expect(screen.getByRole("status").textContent).not.toContain("this task");
  });

  it("still points at the epic on the canvas start page", async () => {
    render(
      <Wrapper>{emptyStartPage({ kind: "epic", epicId: "epic-1" })}</Wrapper>,
    );
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain(
        "Start one in this task",
      );
    });
  });
});
