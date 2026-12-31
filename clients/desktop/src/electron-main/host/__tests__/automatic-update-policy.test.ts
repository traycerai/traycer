import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VerifiedDesktopAuthSessionSnapshot } from "../../auth/desktop-auth-session";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { getHostFsLayout } from "../host-paths";

const state = vi.hoisted(() => ({
  hostId: "local-host",
  generation: "generation-1",
  pinCurrent: true,
}));

vi.mock("../local-host-identity", () => ({
  readLastKnownLocalHostId: vi.fn(async () => state.hostId),
}));
vi.mock("../host-state", () => ({
  attestedInstallGenerationFromDisk: () => state.generation,
  readDesktopHostInstallRecord: vi.fn(async () => ({ version: "1.0.0" })),
}));
vi.mock("@traycer-clients/shared/host-client/host-key-pin", () => ({
  applyHostKeyPinsGuarded: vi.fn(
    async (hosts: readonly HostListItem[], current: () => boolean) => ({
      hosts: state.pinCurrent && current() ? hosts : [],
      notify: vi.fn(),
    }),
  ),
}));

const { automaticUpdatePermission, duringHostPolicyWrite } =
  await import("../automatic-update-policy");

function row(updatePolicy: "auto" | "manual"): HostListItem {
  return {
    hostId: "local-host",
    displayName: "Desk",
    platform: "Linux",
    kind: "machine",
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.0.0",
      lastSeenAt: null,
    },
    owner: { kind: "team", id: "team-1", name: "Team" },
    updatePolicy,
  };
}

function response(hosts: readonly unknown[]): Response {
  return new Response(JSON.stringify({ hosts }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function auth() {
  let snapshot: VerifiedDesktopAuthSessionSnapshot = {
    verified: true,
    status: "signed-in",
    token: "token-1",
    profile: { userId: "user-1", userName: "User", email: "user@example.test" },
    credentialVersion: 1,
  };
  return {
    get: () => snapshot,
    replace: (next: VerifiedDesktopAuthSessionSnapshot) => {
      snapshot = next;
    },
  };
}

const layout = getHostFsLayout("production");
const baseUrl = "https://authn.example.test";

beforeEach(() => {
  state.hostId = "local-host";
  state.generation = "generation-1";
  state.pinCurrent = true;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("automatic update permission", () => {
  it("reads team computers from the real registry URL and grants the matching machine", async () => {
    let include: string | null = null;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      include = new URL(String(input)).searchParams.get("include");
      return response(
        include?.split(",").includes("owner") ? [row("auto")] : [],
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const permission = automaticUpdatePermission(auth(), baseUrl, layout);
    await expect(permission("generation-1")).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(include).toBe("sandboxState,owner,pqKey");
  });

  it("requires the local computer's manual policy even when another row is automatic", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response([{ ...row("auto"), hostId: "remote-host" }, row("manual")]),
      ),
    );
    await expect(
      automaticUpdatePermission(auth(), baseUrl, layout)(null),
    ).resolves.toBe(false);
  });

  it("fails closed when the registry request exceeds the decision deadline", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    await expect(
      automaticUpdatePermission(auth(), baseUrl, layout)(null),
    ).resolves.toBe(false);
  });

  it("discards a registry reply after the signed-in account changes", async () => {
    let release: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ),
    );
    const session = auth();
    const pending = automaticUpdatePermission(session, baseUrl, layout)(null);
    await vi.waitFor(() => expect(release).toBeDefined());
    session.replace({
      ...session.get(),
      token: "token-2",
      credentialVersion: 2,
    });
    release?.(response([row("auto")]));
    await expect(pending).resolves.toBe(false);
  });

  it("discards a registry reply after the installed generation changes", async () => {
    let release: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ),
    );
    const pending = automaticUpdatePermission(auth(), baseUrl, layout)(null);
    await vi.waitFor(() => expect(release).toBeDefined());
    state.generation = "generation-2";
    release?.(response([row("auto")]));
    await expect(pending).resolves.toBe(false);
  });

  it("allows local opt-in when a remote policy write starts before the read", async () => {
    let finishRemote: (() => void) | undefined;
    const remoteWrite = duringHostPolicyWrite(
      "remote-host",
      () =>
        new Promise<void>((resolve) => {
          finishRemote = resolve;
        }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response([row("auto")])),
    );
    try {
      await expect(
        automaticUpdatePermission(auth(), baseUrl, layout)(null),
      ).resolves.toBe(true);
    } finally {
      finishRemote?.();
      await remoteWrite;
    }
  });

  it("allows the local opt-in while a remote policy write remains pending", async () => {
    let release: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ),
    );
    const read = automaticUpdatePermission(auth(), baseUrl, layout)(null);
    await vi.waitFor(() => expect(release).toBeDefined());
    let finishRemote: (() => void) | undefined;
    const remoteWrite = duringHostPolicyWrite(
      "remote-host",
      () =>
        new Promise<void>((resolve) => {
          finishRemote = resolve;
        }),
    );
    release?.(response([row("auto")]));
    try {
      await expect(read).resolves.toBe(true);
    } finally {
      finishRemote?.();
      await remoteWrite;
    }
  });

  it("refuses permission when a matching local write is already pending", async () => {
    let finishLocal: (() => void) | undefined;
    const localWrite = duringHostPolicyWrite(
      "local-host",
      () =>
        new Promise<void>((resolve) => {
          finishLocal = resolve;
        }),
    );
    const fetchMock = vi.fn(async () => response([row("auto")]));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(
        automaticUpdatePermission(auth(), baseUrl, layout)(null),
      ).resolves.toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      finishLocal?.();
      await localWrite;
    }
  });

  it("denies a local write that overlaps a pending registry read, then permits after re-enable", async () => {
    let release: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ),
    );
    const permission = automaticUpdatePermission(auth(), baseUrl, layout);
    const read = permission(null);
    await vi.waitFor(() => expect(release).toBeDefined());
    let finishLocal: (() => void) | undefined;
    const localWrite = duringHostPolicyWrite(
      "local-host",
      () =>
        new Promise<void>((resolve) => {
          finishLocal = resolve;
        }),
    );
    finishLocal?.();
    await localWrite;
    release?.(response([row("auto")]));
    await expect(read).resolves.toBe(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response([row("auto")])),
    );
    await expect(permission(null)).resolves.toBe(true);
  });

  it("does not start a registry read without a verified session", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const signedOut: VerifiedDesktopAuthSessionSnapshot = {
      verified: false,
      status: "signed-out",
      token: null,
      profile: null,
      credentialVersion: 0,
    };
    const noSession = { get: () => signedOut };
    await expect(
      automaticUpdatePermission(noSession, baseUrl, layout)(null),
    ).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", []],
    ["duplicate", [row("auto"), row("auto")]],
    ["sandbox", [{ ...row("auto"), kind: "sandbox" }]],
    ["unknown policy", [{ ...row("auto"), updatePolicy: "unknown" }]],
  ] as const)("fails closed for %s registry rows", async (_label, hosts) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(hosts)),
    );
    await expect(
      automaticUpdatePermission(auth(), baseUrl, layout)(null),
    ).resolves.toBe(false);
  });

  it("rejects a row whose host key pin check fails", async () => {
    state.pinCurrent = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response([row("auto")])),
    );
    await expect(
      automaticUpdatePermission(auth(), baseUrl, layout)(null),
    ).resolves.toBe(false);
  });

  it("discards a registry reply when the local host id changes during the read", async () => {
    let release: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ),
    );
    const pending = automaticUpdatePermission(auth(), baseUrl, layout)(null);
    await vi.waitFor(() => expect(release).toBeDefined());
    state.hostId = "replacement-host";
    release?.(response([row("auto")]));
    await expect(pending).resolves.toBe(false);
  });
});
