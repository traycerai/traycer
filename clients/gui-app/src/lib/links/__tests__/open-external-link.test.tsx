import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { LinkNeedsClickError } from "@traycer-clients/shared/platform/link-needs-click-error";
import { useOpenExternalLink } from "@/lib/links/open-external-link";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useMcpPendingAuthStore,
  type McpPendingAuthEntry,
} from "@/stores/settings/mcp-pending-auth-store";
import { RunnerHostContext } from "@/providers/runner-host-context";

const toastFromRunnerError = vi.hoisted(() =>
  vi.fn<(error: unknown, fallback: string) => void>(),
);
vi.mock("@/lib/runner-error-toast", () => ({ toastFromRunnerError }));

interface BlockedToast {
  readonly action: { readonly label: string; readonly onClick: () => void };
}
const sonner = vi.hoisted(() => ({
  toast: vi.fn<(message: string, options: BlockedToast) => string>(
    () => "blocked-toast",
  ),
  dismiss: vi.fn<(id: string) => void>(),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(sonner.toast, { dismiss: sonner.dismiss }),
}));

const URL_UNDER_TEST = "https://example.test/docs";
const AUTH_URL_UNDER_TEST = "https://example.test/authorize";

function createRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.example/sign-in",
    authnBaseUrl: "https://auth.example",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function renderBridge(runnerHost: IRunnerHost | null) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  function wrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <QueryClientProvider client={queryClient}>
        <RunnerHostContext value={runnerHost}>
          {props.children}
        </RunnerHostContext>
      </QueryClientProvider>
    );
  }
  return {
    queryClient,
    result: renderHook(() => useOpenExternalLink(), { wrapper }).result,
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useOpenExternalLink", () => {
  it("toasts and rejects with no runner host bound", async () => {
    const { result } = renderBridge(null);

    await expect(result.current.mutateAsync(URL_UNDER_TEST)).rejects.toThrow(
      "The desktop link opener is unavailable.",
    );
    expect(toastFromRunnerError).toHaveBeenCalledWith(
      expect.any(Error),
      "Couldn't open link",
    );
  });

  it("toasts and rejects when the bridge refuses", async () => {
    const cause = new Error("no browser on this machine");
    const host = createRunnerHost();
    host.openExternalLink = () => Promise.reject(cause);
    const { result } = renderBridge(host);

    await expect(result.current.mutateAsync(URL_UNDER_TEST)).rejects.toBe(
      cause,
    );
    expect(toastFromRunnerError).toHaveBeenCalledWith(
      cause,
      "Couldn't open link",
    );
  });

  it("resolves quietly on a successful handoff", async () => {
    const host = createRunnerHost();
    const { result } = renderBridge(host);

    await expect(
      result.current.mutateAsync(URL_UNDER_TEST),
    ).resolves.toBeUndefined();
    expect(host.openedExternalLinks).toEqual([URL_UNDER_TEST]);
    expect(toastFromRunnerError).not.toHaveBeenCalled();
  });

  // The pending flag is what the link surfaces disable on, so it has to
  // be true for the whole handoff and false again once it settles.
  it("reports isPending while the handoff is outstanding", async () => {
    let release = (): void => undefined;
    const host = createRunnerHost();
    host.openExternalLink = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const { result } = renderBridge(host);

    expect(result.current.isPending).toBe(false);
    let handoff: Promise<void> = Promise.resolve();
    act(() => {
      handoff = result.current.mutateAsync(URL_UNDER_TEST);
    });
    await waitFor(() => {
      expect(result.current.isPending).toBe(true);
    });

    await act(async () => {
      release();
      await handoff;
    });
    await waitFor(() => {
      expect(result.current.isPending).toBe(false);
    });
  });

  // An authorization URL carries a one-use secret in its query: it must reach
  // the runner as given, beside an ordinary link, without staying readable as
  // the mutation's variables.
  it("hands two concurrent URLs to the runner unchanged and never exposes them as variables", async () => {
    const releases: (() => void)[] = [];
    const reached: string[] = [];
    const host = createRunnerHost();
    host.openExternalLink = (url) =>
      new Promise<void>((resolve) => {
        reached.push(url);
        releases.push(resolve);
      });
    const { result, queryClient } = renderBridge(host);

    let auth: Promise<void> = Promise.resolve();
    let web: Promise<void> = Promise.resolve();
    act(() => {
      auth = result.current.mutateAsync(AUTH_URL_UNDER_TEST);
      web = result.current.mutateAsync(URL_UNDER_TEST);
    });
    await waitFor(() => {
      expect(reached).toHaveLength(2);
    });

    expect(reached).toEqual(
      expect.arrayContaining([AUTH_URL_UNDER_TEST, URL_UNDER_TEST]),
    );
    await waitFor(() => {
      expect(result.current.isPending).toBe(true);
    });
    expect(result.current.variables).toBeUndefined();
    expect(
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state.variables),
    ).toEqual([undefined, undefined]);

    await act(async () => {
      for (const release of releases) release();
      await Promise.all([auth, web]);
    });
    await waitFor(() => {
      expect(result.current.isPending).toBe(false);
    });
    expect(result.current.variables).toBeUndefined();
    expect(
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state.variables),
    ).toEqual([undefined, undefined]);
    expect(toastFromRunnerError).not.toHaveBeenCalled();
  });
});

describe("useOpenExternalLink when the browser needs a click", () => {
  /** Blocks the first open, as a browser does without a recent click. */
  async function openBlocked() {
    const host = createRunnerHost();
    const reached: string[] = [];
    host.openExternalLink = (url) => {
      reached.push(url);
      return reached.length === 1
        ? Promise.reject(new LinkNeedsClickError())
        : Promise.resolve();
    };
    const { result } = renderBridge(host);
    await expect(
      result.current.mutateAsync(AUTH_URL_UNDER_TEST),
    ).rejects.toBeInstanceOf(LinkNeedsClickError);
    return { reached, offer: sonner.toast.mock.calls[0] };
  }

  it("offers the same address on a button that opens it once", async () => {
    const { reached, offer } = await openBlocked();

    expect(offer[0]).toBe("Your browser needs a click to open this.");
    expect(offer[1].action.label).toBe("Open");
    expect(toastFromRunnerError).not.toHaveBeenCalled();

    act(() => {
      offer[1].action.onClick();
      offer[1].action.onClick();
    });
    await waitFor(() => {
      expect(reached).toEqual([AUTH_URL_UNDER_TEST, AUTH_URL_UNDER_TEST]);
    });
  });

  it("takes the offer back at sign-out, and the address with it", async () => {
    useAuthStore.setState({
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    const { reached, offer } = await openBlocked();

    act(() => {
      useAuthStore.setState({ contextMetadata: null });
    });
    offer[1].action.onClick();

    expect(sonner.dismiss).toHaveBeenCalledWith("blocked-toast");
    expect(reached).toHaveLength(1);
  });

  it("takes the offer back when its MCP sign-in ends", async () => {
    const entry: McpPendingAuthEntry = {
      key: {
        providerId: "claude-code",
        scope: "global",
        workspaceRoot: null,
        serverName: "linear",
      },
      hostId: "host-1",
      startedAt: 0,
      start: null,
      opened: true,
      authorizationUrl: AUTH_URL_UNDER_TEST,
      instruction: null,
    };
    useMcpPendingAuthStore.getState().replace("linear", undefined, entry);
    await openBlocked();

    useMcpPendingAuthStore.getState().replace("linear", entry, null);

    expect(sonner.dismiss).toHaveBeenCalledWith("blocked-toast");
  });
});
