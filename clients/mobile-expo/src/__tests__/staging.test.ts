import * as SecureStore from "expo-secure-store";
import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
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

it("polls staging until approved, saves only the access token and lists the user's online computers", async () => {
  http
    .mockResolvedValueOnce(Response.json(code))
    .mockResolvedValueOnce(new Response(null, { status: 428 }));
  queueApproval();
  const show = vi.fn();
  const pending = staging.signIn(show, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(2000);
  const account = await pending;
  expect(show).toHaveBeenCalledWith(
    code.user_code,
    code.verification_uri_complete,
  );
  const [url, poll] = http.mock.calls[1];
  expect(url).toBe("https://authn.dev.traycer.ai/api/v3/auth/device/token");
  expect(JSON.parse(String(poll?.body))).toEqual({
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
