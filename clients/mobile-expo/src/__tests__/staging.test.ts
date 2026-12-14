import * as SecureStore from "expo-secure-store";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE as host } from "@traycer/protocol/host/__fixtures__/host-status-golden-fixture";
import {
  createRemoteHostTransport,
  retireAllRemoteSessions,
} from "@traycer-clients/shared/host-transport/remote/index";
import { staging } from "../staging";

vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 7,
}));
vi.mock("@traycer-clients/shared/host-transport/remote/index", () => ({
  createRemoteHostTransport: vi.fn(),
  retireAllRemoteSessions: vi.fn(),
}));
vi.mock("@traycer/protocol/host/registry", () => ({
  hostRpcRegistry: {},
  hostStreamRpcRegistry: {},
}));

const http = vi.fn<typeof fetch>();
const user = createAuthenticatedUserFixture(undefined);
const personal = { ...host, owner: { kind: "user", id: user.user.id } };
const code = {
  device_code: "device",
  user_code: "ABCD",
  verification_uri: "https://dev.traycer.ai/approve",
  verification_uri_complete: "https://dev.traycer.ai/approve?code=ABCD",
  interval: 1,
  expires_in: 60,
};

function identityResponse() {
  return Response.json(user, {
    headers: { "x-traycer-user-record-version": "3.0" },
  });
}

function queueApproval() {
  http
    .mockResolvedValueOnce(
      Response.json({ token: "access", refreshToken: "refresh" }),
    )
    .mockResolvedValueOnce(identityResponse());
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", http);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("desktop link sign-in", () => {
  const signIn = staging.signInWithLinkCode;
  assert.isDefined(signIn);
  const link = "https://dev.traycer.ai/link?code=ABCDE-FGHJK";
  const claim = {
    status: "claimed",
    secret: "poll",
    interval: 1,
    matchCode: "07",
  };
  const approval = {
    token: "access",
    refreshToken: "refresh",
    familyId: "family",
  };

  it.each([
    "https://traycer.ai/link?code=ABCDE-FGHJK",
    link + "&code=12345-67890",
    link + "#fragment",
    "https://dev.traycer.ai/link?code=short",
  ])("rejects %s before making a claim", async (raw) => {
    await expect(
      signIn(raw, new AbortController().signal, vi.fn()),
    ).rejects.toThrow(/link code/);
    expect(http).not.toHaveBeenCalled();
  });

  it("shows both comparison digits while waiting and signs in after approval", async () => {
    http
      .mockResolvedValueOnce(Response.json(claim))
      .mockResolvedValueOnce(new Response(null, { status: 428 }))
      .mockResolvedValueOnce(Response.json(approval))
      .mockResolvedValueOnce(identityResponse());
    const show = vi.fn();
    const pending = signIn(link, new AbortController().signal, show);
    await vi.advanceTimersByTimeAsync(1000);
    expect(show).toHaveBeenCalledExactlyOnceWith("07");
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    const [[url, request], [, poll]] = http.mock.calls;
    expect(url).toBe("https://authn.dev.traycer.ai/api/v3/auth/link/claim");
    assert(typeof request?.body === "string");
    expect(JSON.parse(request.body)).toMatchObject({
      code: "ABCDEFGHJK",
      acceptMatchCode: true,
    });
    assert(typeof poll?.body === "string");
    expect(JSON.parse(poll.body)).toEqual({ secret: claim.secret });
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).resolves.toMatchObject({ userId: user.user.id });
    expect(SecureStore.setItemAsync).toHaveBeenCalledExactlyOnceWith(
      "staging.access",
      approval.token,
      expect.anything(),
    );
  });

  it("abandons an in-flight poll and ignores approval after cancellation", async () => {
    const late = Promise.withResolvers<Response>();
    http
      .mockResolvedValueOnce(Response.json(claim))
      .mockReturnValueOnce(late.promise);
    const attempt = new AbortController();
    const pending = signIn("abcde fghjk", attempt.signal, vi.fn());
    await vi.advanceTimersByTimeAsync(1000);
    expect(http).toHaveBeenLastCalledWith(
      "https://authn.dev.traycer.ai/api/v3/auth/link/token",
      expect.anything(),
    );
    attempt.abort();
    await expect(pending).rejects.toThrow();
    late.resolve(Response.json(approval));
    await vi.runAllTimersAsync();
    expect(http).toHaveBeenCalledTimes(2);
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
  });
});

it("polls staging until approved, saves only the access token and lists the user's online computers", async () => {
  http
    .mockResolvedValueOnce(Response.json(code))
    .mockResolvedValueOnce(new Response(null, { status: 428 }));
  queueApproval();
  const show = vi.fn();
  const startedAt = Date.now();
  const pending = staging.signIn(show, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(2000);
  const account = await pending;
  expect(show).toHaveBeenCalledWith(
    code.user_code,
    code.verification_uri_complete,
    {
      expiresAtMs: startedAt + code.expires_in * 1000,
      verificationUri: code.verification_uri,
    },
  );
  const [url, poll] = http.mock.calls[1];
  expect(url).toBe("https://authn.dev.traycer.ai/api/v3/auth/device/token");
  assert(typeof poll?.body === "string");
  expect(JSON.parse(poll.body)).toEqual({
    device_code: code.device_code,
    client_id: "mobile",
  });
  expect(SecureStore.setItemAsync).toHaveBeenCalledExactlyOnceWith(
    "staging.access",
    "access",
    {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    },
  );

  const hosts = [
    personal,
    { ...host, hostId: "unknown-owner" },
    { ...host, hostId: "other", owner: { kind: "user", id: "someone-else" } },
    {
      ...host,
      hostId: "team",
      owner: { kind: "team", id: user.user.id, name: "Team" },
    },
    { ...personal, hostId: "sandbox", kind: "sandbox" },
    {
      ...personal,
      hostId: "offline",
      status: { ...host.status, connectivity: "offline" },
    },
  ];
  http.mockResolvedValueOnce(Response.json({ hosts }));
  expect(await account.computers()).toEqual([
    { hostId: host.hostId, name: host.displayName },
  ]);
});

it("stops before polling at the code's expiry deadline", async () => {
  http.mockResolvedValueOnce(
    Response.json({ ...code, expires_in: code.interval }),
  );
  const expired = expect(
    staging.signIn(vi.fn(), new AbortController().signal),
  ).rejects.toThrow(/expired/);
  await vi.advanceTimersByTimeAsync(1000);
  await expired;
  expect(http).toHaveBeenCalledOnce();
});

it("removes a token if sign-in is canceled during the native write", async () => {
  http.mockResolvedValueOnce(Response.json(code));
  queueApproval();
  const attempt = new AbortController();
  vi.mocked(SecureStore.setItemAsync).mockImplementationOnce(async () =>
    attempt.abort(),
  );
  const canceled = expect(
    staging.signIn(vi.fn(), attempt.signal),
  ).rejects.toThrow(/canceled/);
  await vi.advanceTimersByTimeAsync(1000);
  await canceled;
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith("staging.access");
});

it("forgets an expired saved token", async () => {
  vi.mocked(SecureStore.getItemAsync).mockResolvedValueOnce("expired");
  http.mockResolvedValueOnce(new Response(null, { status: 401 }));
  expect(await staging.restore()).toBeNull();
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith("staging.access");
});

it("discards late directory results and blocks new requests after sign-out", async () => {
  vi.mocked(SecureStore.getItemAsync).mockResolvedValueOnce("access");
  http.mockResolvedValueOnce(identityResponse());
  const account = await staging.restore();
  assert.isNotNull(account);
  const late = Promise.withResolvers<Response>();
  http.mockReturnValueOnce(late.promise);
  const connecting = expect(account.connect(host.hostId)).rejects.toThrow(
    /sign in again/i,
  );
  await account.signOut();
  expect(retireAllRemoteSessions).toHaveBeenCalledOnce();
  late.resolve(Response.json({ hosts: [personal] }));
  await connecting;
  await expect(account.computers()).rejects.toThrow(/sign in again/i);
  expect(createRemoteHostTransport).not.toHaveBeenCalled();
  expect(http).toHaveBeenCalledTimes(2);
});
