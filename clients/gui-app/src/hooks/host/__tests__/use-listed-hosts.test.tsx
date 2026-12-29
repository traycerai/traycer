import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostFetchOutcome } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { useListedHosts } from "@/hooks/host/use-listed-hosts";
import { HostDirectoryService } from "@/lib/host";
import { HostDirectoryTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { useAuthStore } from "@/stores/auth/auth-store";

const LOCAL: LocalHostSnapshot = {
  hostId: "this-machine",
  websocketUrl: "ws://127.0.0.1:4917/rpc",
  version: "1.2.3",
  pid: 4242,
  systemHostName: "this-machine",
  displayName: "This machine",
  availability: "available",
};

afterEach(() => {
  cleanup();
  useAuthStore.getState().setSignedOut();
});

/** This machine's directory, whose list of `account` answers `answers` in turn. */
async function startedDirectory(
  answers: RemoteHostFetchOutcome[],
  account: () => string,
): Promise<HostDirectoryService> {
  const directory = new HostDirectoryService({
    authContextId: account,
    credentialGeneration: null,
    onRegistryPollTick: null,
    localHostIdSeeder: null,
    runnerHost: new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: LOCAL,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    }),
    remoteFetcher: () => Promise.resolve(answers.shift() ?? { kind: "failed" }),
  });
  onTestFinished(() => directory.dispose());
  await directory.start();
  return directory;
}

function renderListedHosts(directory: HostDirectoryService) {
  return renderHook(() => useListedHosts(), {
    wrapper: ({ children }) => (
      <HostDirectoryTestProvider directory={directory}>
        {children}
      </HostDirectoryTestProvider>
    ),
  });
}

describe("useListedHosts", () => {
  it("is null until the list is read, then holds this machine on an answer that changes no row", async () => {
    const directory = await startedDirectory(
      [{ kind: "failed" }, { kind: "hosts", entries: [] }],
      () => "viewer",
    );
    const { result } = renderListedHosts(directory);
    expect(result.current).toBeNull();

    await act(() => directory.refresh());

    expect(result.current).toMatchObject([
      { hostId: LOCAL.hostId, owner: null },
    ]);
  });

  it("is null from the moment another account signs in until its list is read, though that has the same rows", async () => {
    let account = "viewer";
    const directory = await startedDirectory(
      [
        { kind: "hosts", entries: [] },
        { kind: "hosts", entries: [] },
      ],
      () => account,
    );
    const { result } = renderListedHosts(directory);
    expect(result.current).toHaveLength(1);

    account = "other";
    act(() =>
      useAuthStore
        .getState()
        .setSignedIn(
          { userId: "other", userName: "Other", email: "o@example.com" },
          { userId: "other", username: "Other" },
          [],
        ),
    );
    expect(result.current).toBeNull();

    await act(() => directory.refresh());

    expect(result.current).toHaveLength(1);
  });

  it("is null where there is no host binding", () => {
    const { result } = renderHook(() => useListedHosts());

    expect(result.current).toBeNull();
  });
});
