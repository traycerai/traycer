import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { staticKeyHex } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { SELECTION_AUTHORITY_CONTRACT_VERSION } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { LinkNeedsClickError } from "@traycer-clients/shared/platform/link-needs-click-error";
import type { SystemResumeEvent } from "@traycer-clients/shared/platform/runner-host";
import { WebRunnerHost } from "../src/web-runner-host";
import { WEB_RUNNER_HOST_OPTIONS } from "./web-runner-host-options";
import { installWebLocks } from "@traycer-clients/shared/auth/web-session/__tests__/web-page";

function runner(): WebRunnerHost {
  return new WebRunnerHost(WEB_RUNNER_HOST_OPTIONS);
}

function storedValues(storage: Storage): string {
  return Array.from({ length: storage.length }, (_, index) => {
    const key = storage.key(index) ?? "";
    return `${key}=${storage.getItem(key)}`;
  }).join("\n");
}

function offlineRow(hostId: string): HostListItem {
  return {
    hostId,
    displayName: null,
    platform: null,
    kind: "personal",
    publicKey: staticKeyHex(hostId),
    pqPublicKey: null,
    owner: { kind: "user", id: "user-1" },
    createdAt: "2026-01-01T00:00:00.000Z",
    status: {
      connectivity: "offline",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
    updatePolicy: "manual",
  };
}

function signInAs(
  host: WebRunnerHost,
  token: string,
  userId: string,
): Promise<unknown> {
  return host.tokenStore.signIn(
    { token, refreshToken: `${token}-refresh` },
    { id: userId, email: `${userId}@example.com`, name: userId },
  );
}

/** What the start page's notice reads of the computer list. */
async function computerList(host: WebRunnerHost) {
  const attached = await host.selectionAuthority.attach(
    SELECTION_AUTHORITY_CONTRACT_VERSION,
    [],
  );
  if (!attached.ok) throw new Error("the authority refused the window");
  return attached.snapshot.fleetMembership;
}

/**
 * A host signed in as `user-1` whose list of two offline computers is read.
 * After `hold()` a read parks until the test calls `answer`.
 */
async function signedInWithTwoComputers() {
  const listing = { holding: false };
  const reached = Promise.withResolvers<void>();
  const onHeldRequest = vi.fn(() => reached.resolve());
  const held = Promise.withResolvers<readonly HostListItem[]>();
  const rows = [offlineRow("desktop"), offlineRow("laptop")];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(() => {
      if (!listing.holding) {
        return Promise.resolve(Response.json({ hosts: rows }));
      }
      onHeldRequest();
      return held.promise.then((hosts) => Response.json({ hosts }));
    }),
  );
  const host = runner();
  await signInAs(host, "access-token", "user-1");
  await expect(host.refreshHostFleet()).resolves.toEqual({
    kind: "published",
  });
  return {
    host,
    readingStarted: reached.promise,
    onHeldRequest,
    answer: held.resolve,
    hold: () => {
      listing.holding = true;
    },
  };
}

describe("WebRunnerHost", () => {
  beforeEach(() => {
    installWebLocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(document, "visibilityState");
    Reflect.deleteProperty(navigator, "userActivation");
  });

  it.each(["javascript:alert(1)", "vscode://file/etc/passwd"])(
    "refuses to open %s",
    async (url) => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);

      await expect(runner().openExternalLink(url)).rejects.toThrow();

      expect(open).not.toHaveBeenCalled();
    },
  );

  it("opens an https link in a tab that cannot reach back", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);

    await runner().openExternalLink("https://docs.traycer.test/page");

    expect(open).toHaveBeenCalledWith(
      "https://docs.traycer.test/page",
      "_blank",
      "noopener",
    );
  });

  it.each([
    { isActive: true, opened: true },
    { isActive: false, opened: false },
  ])(
    "opens a tab only just after a click (recent click: $isActive)",
    async ({ isActive, opened }) => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      Object.defineProperty(navigator, "userActivation", {
        configurable: true,
        value: { isActive },
      });

      const result = await runner()
        .openExternalLink("https://docs.traycer.test/page")
        .catch((error: unknown) => error);

      expect(result instanceof LinkNeedsClickError).toBe(!opened);
      expect(open).toHaveBeenCalledTimes(opened ? 1 : 0);
    },
  );

  it("resumes once, with no background time, when a hidden page is seen again", () => {
    let state: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => state,
    });
    const resumes: SystemResumeEvent[] = [];
    runner().onSystemResumed((event) => resumes.push(event));
    const becomes = (next: DocumentVisibilityState): void => {
      state = next;
      document.dispatchEvent(new Event("visibilitychange"));
    };

    becomes("hidden");
    becomes("visible");
    becomes("visible");

    expect(resumes).toEqual([{ backgroundedForMs: null, screenLocked: false }]);
  });

  it("starts the device flow as the web client", async () => {
    const fetchMock = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 500 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await runner().deviceFlow.start();

    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      client_id: "web",
      host_label: "Traycer Web",
    });
  });

  // Without a store the app refuses every Connect before sending anything.
  it("gives the app a connector store, and no scheme to return by", async () => {
    const host = runner();

    await expect(
      host.connectorReturnStore.restore({
        userId: "user-1",
        familyId: "family-1",
      }),
    ).resolves.toEqual([]);
    expect(host.connectorReturnScheme).toBeNull();
  });

  it("keeps a minted computer pass out of the browser's storage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) =>
        String(input).endsWith("/session-grant")
          ? Response.json({
              session_grant: "host-pass-1",
              session_grant_expires_in: 3600,
            })
          : Response.json({ hosts: [] }),
      ),
    );
    const host = runner();
    await host.tokenStore.signIn(
      { token: "access-token", refreshToken: "refresh-token" },
      { id: "user-1", email: "user-1@example.com", name: "User 1" },
    );
    // The auth service binds the verified sign-in in the running app.
    host.hostTokens.bindSignIn(() => "access-token");

    await expect(
      host.hostTokens.obtain("user-1", "host-1", false, {
        signal: null,
        owner: null,
      }),
    ).resolves.toMatchObject({ kind: "ok" });

    // The sign-in is there, so the storage read is the one the app writes to.
    expect(storedValues(localStorage)).toContain("access-token");
    expect(storedValues(localStorage)).not.toContain("host-pass-1");
    expect(storedValues(sessionStorage)).not.toContain("host-pass-1");
  });

  it("keeps the computer list complete through a sign-in renewal", async () => {
    const { host } = await signedInWithTwoComputers();

    const current = await host.tokenStore.get();
    if (current === null) throw new Error("expected a signed-in page");
    const ownsList = host.sandboxListTransport.inProcess?.capture(
      current.user.id,
      current.token,
    );
    expect(ownsList?.()).toBe(true);
    await signInAs(host, "access-token-2", "user-1");

    expect(ownsList?.()).toBe(false);
    await expect(computerList(host)).resolves.toEqual({
      accountId: "user-1",
      complete: true,
      hostIds: ["desktop", "laptop"],
    });
  });

  it("empties the computer list when another person signs in", async () => {
    const { host, hold, answer } = await signedInWithTwoComputers();
    // The new person's own list has not answered yet.
    hold();

    await signInAs(host, "access-token-2", "user-2");

    await expect(computerList(host)).resolves.toBeUndefined();
    answer([]);
  });

  it("drops a list read that a sign-in renewal overtook", async () => {
    const { host, readingStarted, onHeldRequest, answer, hold } =
      await signedInWithTwoComputers();
    hold();
    const reading = host.refreshHostFleet();
    await readingStarted;
    expect(onHeldRequest).toHaveBeenCalledOnce();

    await signInAs(host, "access-token-2", "user-1");
    answer([offlineRow("answered-to-the-old-sign-in")]);

    await expect(reading).resolves.toEqual({ kind: "superseded" });
    expect(host.selectionFleet.snapshot().registryHostIds).toEqual([
      "desktop",
      "laptop",
    ]);
  });
});
