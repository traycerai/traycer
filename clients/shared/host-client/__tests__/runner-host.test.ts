import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  HostInstallResult,
  LocalHostSnapshot,
} from "../../platform/runner-host";
import { mockLocalHostEntry } from "../mock/mock-host-directory";
import { MockRunnerHost } from "../mock/mock-runner-host";
import {
  ENVIRONMENT_PROVIDERS_RESULT,
  ENVIRONMENT_SECRETS_ANSWERS,
  environmentProvidersFetch,
} from "../../test-fixtures/environment-providers-answers";

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeSnapshot(hostId: string): LocalHostSnapshot {
  return {
    hostId,
    websocketUrl: `ws://127.0.0.1:4917/${hostId}`,
    version: "0.0.0-mock",
    pid: 4242,
    systemHostName: hostId,
    displayName: hostId,
    availability: "available",
  };
}

describe("MockRunnerHost - IRunnerHost contract", () => {
  it("routes sandbox setup build calls through the browser HTTP transport", async () => {
    const requests: Array<{
      url: string;
      method: string;
      body: string | null;
    }> = [];
    const responses = [
      { status: 200, body: { builds: [] } },
      { status: 200, body: { text: "build log", before: null, detail: null } },
      { status: 200, body: { buildId: "build-new" } },
      { status: 200, body: { buildIds: ["build-new"] } },
      {
        status: 200,
        body: {
          os: "linux",
          turnOnCount: 7,
          approvalNumber: 3,
          versionId: "version-4",
        },
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const response = responses.shift();
        if (response === undefined) throw new Error("unexpected request");
        requests.push({
          url: String(input),
          method: init?.method ?? "GET",
          body: typeof init?.body === "string" ? init.body : null,
        });
        return new Response(JSON.stringify(response.body), {
          status: response.status,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const approval = {
      os: "linux" as const,
      turnOnCount: 7,
      approvalNumber: 3,
    };

    await expect(
      host.listSandboxSetupBuilds("bearer", "env-1"),
    ).resolves.toEqual({
      kind: "ok",
      value: { builds: [] },
    });
    await expect(
      host.readSandboxSetupBuildLog(
        "bearer",
        "env-1",
        "build-1",
        "page/first+second",
      ),
    ).resolves.toEqual({
      kind: "ok",
      value: { text: "build log", before: null, detail: null },
    });
    await expect(
      host.rebuildSandboxSetup("bearer", "env-1", approval),
    ).resolves.toEqual({ kind: "ok", value: { buildId: "build-new" } });
    await expect(
      host.cancelSandboxSetupBuild("bearer", "env-1", approval),
    ).resolves.toEqual({ kind: "ok", value: { buildIds: ["build-new"] } });
    await expect(
      host.useSandboxSetupBuild("bearer", "env-1", "build-1", 7),
    ).resolves.toEqual({
      kind: "ok",
      value: { ...approval, versionId: "version-4" },
    });

    expect(requests).toEqual([
      {
        url: "https://server.test.invalid/api/sandboxes/setup/environments/env-1/builds",
        method: "GET",
        body: null,
      },
      {
        url: "https://server.test.invalid/api/sandboxes/setup/environments/env-1/builds/build-1/log?before=page%2Ffirst%2Bsecond",
        method: "GET",
        body: null,
      },
      {
        url: "https://server.test.invalid/api/sandboxes/setup/environments/env-1/rebuild",
        method: "POST",
        body: JSON.stringify(approval),
      },
      {
        url: "https://server.test.invalid/api/sandboxes/setup/environments/env-1/cancel",
        method: "POST",
        body: JSON.stringify(approval),
      },
      {
        url: "https://server.test.invalid/api/sandboxes/setup/environments/env-1/builds/build-1/use",
        method: "POST",
        body: JSON.stringify({ turnOnCount: 7 }),
      },
    ]);
  });

  it("distinguishes a missing setup route from a missing build", async () => {
    const bodies = [
      JSON.stringify({ code: "ROUTE_NOT_FOUND" }),
      JSON.stringify({ statusCode: 404 }),
      "<html>404</html>",
      JSON.stringify({ code: "SANDBOX_SETUP_BUILD_NOT_FOUND" }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const body = bodies.shift();
        if (body === undefined) throw new Error("unexpected request");
        return new Response(body, { status: 404 });
      }),
    );
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    await expect(
      host.listSandboxSetupBuilds("bearer", "env-1"),
    ).resolves.toEqual({ kind: "route-missing" });
    await expect(
      host.rebuildSandboxSetup("bearer", "env-1", {
        os: "linux",
        turnOnCount: 7,
        approvalNumber: 3,
      }),
    ).resolves.toEqual({ kind: "route-missing" });
    await expect(
      host.useSandboxSetupBuild("bearer", "env-1", "older", 7),
    ).resolves.toEqual({ kind: "route-missing" });
    await expect(
      host.readSandboxSetupBuildLog("bearer", "env-1", "gone", null),
    ).resolves.toEqual({ kind: "refused", status: 404 });
  });

  it("emits the current local-host snapshot synchronously on subscribe", () => {
    const snapshot = makeSnapshot("mock-1");
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: snapshot,
      hosts: [mockLocalHostEntry],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    const handler = vi.fn();
    const subscription = host.onLocalHostChange(handler);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(snapshot);

    subscription.dispose();
  });

  it("emits `null` synchronously when no local host is present", () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    const handler = vi.fn();
    host.onLocalHostChange(handler);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(null);
  });

  it("forwards subsequent local-host transitions to live subscribers", () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    const handler = vi.fn();
    host.onLocalHostChange(handler);
    handler.mockClear();

    const snapshot = makeSnapshot("mock-2");
    host.setLocalHost(snapshot);
    host.setLocalHost(null);

    expect(handler).toHaveBeenNthCalledWith(1, snapshot);
    expect(handler).toHaveBeenNthCalledWith(2, null);
  });

  it("stops delivering transitions once the subscription is disposed", () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    const handler = vi.fn();
    const subscription = host.onLocalHostChange(handler);
    subscription.dispose();
    handler.mockClear();

    host.setLocalHost(makeSnapshot("mock-3"));
    expect(handler).not.toHaveBeenCalled();
  });

  it("fans out the payload-free browser-return signal to every subscriber", () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    const handler = vi.fn();
    host.onAuthCallback(handler);

    host.emitAuthCallback();
    host.emitAuthCallback();

    // Payload-free: it only signals "the browser returned"; the device poll
    // carries the token, not this callback.
    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenNthCalledWith(1);
  });

  it("exposes no-op tray and notification surfaces that never fire", async () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    const traySelection = vi.fn();
    const notificationClick = vi.fn();
    host.tray.onEpicSelected(traySelection);
    host.notifications.onClick(notificationClick);

    await host.tray.setIndicator("attention");
    await host.tray.setEpics([
      { epicId: "e1", title: "Epic 1", subtitle: "2 hours ago" },
    ]);
    await host.notifications.show(
      "Title",
      "Body",
      { kind: "info" },
      null,
      "delivery-1",
      "host",
      null,
      null,
      null,
    );

    expect(host.tray.indicator).toBe("attention");
    expect(host.tray.epics).toHaveLength(1);
    expect(host.notificationsSent).toEqual([
      {
        title: "Title",
        body: "Body",
        payload: { kind: "info" },
        replaceKey: null,
        deliveryKey: "delivery-1",
        feedSource: "host",
        foregroundAppLocal: null,
        feedOccurrences: null,
      },
    ]);
    expect(traySelection).not.toHaveBeenCalled();
    expect(notificationClick).not.toHaveBeenCalled();
  });

  it("persists secure-storage writes in memory across get/delete", async () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    await host.secureStorage.set("traycer.token", "tok");
    await expect(host.secureStorage.get("traycer.token")).resolves.toBe("tok");
    await host.secureStorage.delete("traycer.token");
    await expect(host.secureStorage.get("traycer.token")).resolves.toBe(null);
  });

  it("exposes a configurable mock host list", () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [mockLocalHostEntry],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    expect(host.hosts).toEqual([mockLocalHostEntry]);
    host.setHosts([]);
    expect(host.hosts).toEqual([]);
  });

  it("returns configured workspace-folder picker selections", async () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: ["/tmp/project-a"],
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    await expect(host.workspaceFolders.pickFolders()).resolves.toEqual([
      "/tmp/project-a",
    ]);
    host.setWorkspaceFolderPickerPaths(["/tmp/project-b", "/tmp/project-c"]);
    await expect(host.workspaceFolders.pickFolders()).resolves.toEqual([
      "/tmp/project-b",
      "/tmp/project-c",
    ]);
  });

  it("does not expose a remoteHosts surface on the runner host", () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [mockLocalHostEntry],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    expect("remoteHosts" in host).toBe(false);
  });

  it("round-trips the tokenStore through signIn/get/delete", async () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    await expect(host.tokenStore.get()).resolves.toBe(null);

    await host.tokenStore.signIn(
      { token: "foo", refreshToken: "foo-refresh" },
      { id: "u1", email: "u1@example.com", name: "U One" },
    );
    // No `authnBaseUrl`: the stored session carries only the token pair and the
    // cached identity. The origin lives on the runner host's own config (the
    // `authnBaseUrl` option above), which is what the refresh closes over.
    await expect(host.tokenStore.get()).resolves.toEqual({
      token: "foo",
      refreshToken: "foo-refresh",
      savedAt: expect.any(String),
      user: { id: "u1", email: "u1@example.com", name: "U One" },
    });

    await host.tokenStore.delete(undefined);
    await expect(host.tokenStore.get()).resolves.toBe(null);
  });

  it("resolves requestHostRespawn and increments the test counter", async () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    expect(host.requestHostRespawnCalls).toBe(0);

    await expect(host.requestHostRespawn()).resolves.toEqual({
      kind: "restarted",
    });
    expect(host.requestHostRespawnCalls).toBe(1);

    await host.requestHostRespawn();
    expect(host.requestHostRespawnCalls).toBe(2);
  });

  it("restarts through forceRestartUnresponsiveHost only for the offer the host reports unresponsive", async () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    await expect(
      host.forceRestartUnresponsiveHost({ pid: 4242, offerId: 7 }),
    ).resolves.toEqual({
      kind: "declined",
      message: "The host is no longer unresponsive.",
    });
    expect(host.requestHostRespawnCalls).toBe(0);

    host.setLocalHostUnresponsive({
      pid: 4242,
      offerId: 7,
      unreachableForMs: 600_000,
    });
    // A pid or an offer id other than the reported one is declined.
    await expect(
      host.forceRestartUnresponsiveHost({ pid: 9999, offerId: 7 }),
    ).resolves.toEqual({
      kind: "declined",
      message: "The host is no longer unresponsive.",
    });
    await expect(
      host.forceRestartUnresponsiveHost({ pid: 4242, offerId: 8 }),
    ).resolves.toEqual({
      kind: "declined",
      message: "The host is no longer unresponsive.",
    });
    expect(host.requestHostRespawnCalls).toBe(0);
    await expect(
      host.forceRestartUnresponsiveHost({ pid: 4242, offerId: 7 }),
    ).resolves.toEqual({ kind: "restarted" });
    expect(host.requestHostRespawnCalls).toBe(1);
  });

  it.each(ENVIRONMENT_SECRETS_ANSWERS)(
    "counts an environment's providers from $server",
    async ({ secrets }) => {
      const fetchMock = vi.fn<typeof fetch>(environmentProvidersFetch(secrets));
      vi.stubGlobal("fetch", fetchMock);
      const host = new MockRunnerHost({
        signInUrl: "https://auth.traycer.invalid/sign-in",
        authnBaseUrl: "http://localhost:5005",
        localHost: null,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: undefined,
        traycerCli: undefined,
      });

      await expect(
        host.getEnvironmentProviders("bearer-1", "env-acme"),
      ).resolves.toEqual(ENVIRONMENT_PROVIDERS_RESULT);
      expect(fetchMock.mock.calls.map(([input]) => input)).toEqual([
        "http://localhost:5005/api/v3/environments/env-acme/secrets?omit=holders,removed",
        "http://localhost:5005/api/v3/environments/env-acme/secrets/harness-connections",
      ]);
    },
  );

  it("reflects the authnBaseUrl option on the constructed host", () => {
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "https://authn.traycer.invalid",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });

    expect(host.authnBaseUrl).toBe("https://authn.traycer.invalid");
  });
});

describe("HostInstallResult.serviceLifecycle.postSwapAction shape", () => {
  it("accepts the exact literal union the CLI emits and nothing else", () => {
    // Type-level regression: each literal must compile. Adding or removing a
    // member here without updating `IHostManagement.installHost` callers
    // will surface as a compile error.
    const all: ReadonlyArray<
      HostInstallResult["serviceLifecycle"]["postSwapAction"]
    > = ["install", "restart", "start", "none"];
    expect(all).toEqual(["install", "restart", "start", "none"]);
  });
});
