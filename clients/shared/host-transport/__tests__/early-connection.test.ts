import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fetchRegisteredHostsViaHttp } from "../../host-client/remote-fetcher";
import { startEarlyConnection } from "../early-connection";
import { mintRelayPassWithHostTokenViaHttp } from "../remote/grant-client";
import { createWhatwgStreamWebSocketFactory } from "../whatwg-stream-ws-factory";

const AUTHN = "https://authn.example.invalid";
const RELAY = "wss://relay.example.invalid/attach";
const LEG = `${RELAY}?grant=early-grant&park=1`;

/** A socket the test opens, feeds and ends. */
class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static made: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  binaryType = "blob";

  constructor(readonly url: string) {
    super();
    FakeSocket.made.push(this);
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  say(data: string): void {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  close(code: number, reason: string): void {
    this.readyState = FakeSocket.CLOSED;
    this.dispatchEvent(
      new CloseEvent("close", { code, reason, wasClean: true }),
    );
  }
}

const grantAnswer = (grant: string): Response =>
  Response.json({
    grant,
    expires_in: 300,
    session_grant: "host-token",
    session_grant_expires_in: 300,
  });

const network = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const countOf = (path: string): number =>
  network.mock.calls.filter(([url]) => new URL(url).pathname.endsWith(path))
    .length;

function begin(hostId: string | null): void {
  startEarlyConnection({
    authnBaseUrl: AUTHN,
    relayAttachUrl: RELAY,
    send: (url, init) => network(String(url), init),
    bearer: "sign-in",
    hostId,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.made = [];
  network.mockReset();
  network.mockImplementation((url) =>
    Promise.resolve(
      url.endsWith("/attach-grant")
        ? grantAnswer(countOf("/attach-grant") === 1 ? "early-grant" : "later")
        : Response.json({ hosts: [] }),
    ),
  );
  vi.stubGlobal("fetch", network);
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(() => {
  vi.advanceTimersByTime(60_000);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("answers both of the app's first list reads with the one asked for early", async () => {
  begin(null);
  await expect(
    Promise.all([
      fetchRegisteredHostsViaHttp(AUTHN, "sign-in"),
      fetchRegisteredHostsViaHttp(AUTHN, "sign-in"),
    ]),
  ).resolves.toMatchObject([{ kind: "ok" }, { kind: "ok" }]);
  expect(countOf("/hosts")).toBe(1);
});

it("asks again under another sign-in, and once the early answer is old", async () => {
  begin(null);
  await fetchRegisteredHostsViaHttp(AUTHN, "another-sign-in");
  expect(countOf("/hosts")).toBe(2);
  vi.advanceTimersByTime(5_000);
  await fetchRegisteredHostsViaHttp(AUTHN, "sign-in");
  expect(countOf("/hosts")).toBe(3);
});

it("sends the app's own request when the early one never completed", async () => {
  network.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  begin(null);
  await expect(
    fetchRegisteredHostsViaHttp(AUTHN, "sign-in"),
  ).resolves.toMatchObject({ kind: "ok" });
});

it("sends the app's own request when the early one was refused", async () => {
  network.mockResolvedValueOnce(new Response(null, { status: 503 }));
  begin(null);
  await expect(
    fetchRegisteredHostsViaHttp(AUTHN, "sign-in"),
  ).resolves.toMatchObject({ kind: "ok" });
  expect(countOf("/hosts")).toBe(2);
});

it("hands over the grant for as long as its leg is kept", async () => {
  begin("host-1");
  await vi.waitFor(() => expect(FakeSocket.made).toHaveLength(1));
  vi.advanceTimersByTime(19_000);
  await expect(
    mintRelayPassWithHostTokenViaHttp(AUTHN, "host-1", "sign-in"),
  ).resolves.toMatchObject({ grant: { grant: "early-grant" } });
  // The app dials a while after it took the grant.
  vi.advanceTimersByTime(5_000);
  createWhatwgStreamWebSocketFactory().create(LEG, "interactive");
  expect(FakeSocket.made).toHaveLength(1);
  expect(FakeSocket.made[0].readyState).not.toBe(FakeSocket.CLOSED);
});

it("hands over one grant and the leg it opened, with all the leg has said", async () => {
  begin("host-1");
  await vi.waitFor(() => expect(FakeSocket.made).toHaveLength(1));
  const [early] = FakeSocket.made;
  expect(early.url).toBe(LEG);
  early.open();
  early.say("attached");

  const first = await mintRelayPassWithHostTokenViaHttp(
    AUTHN,
    "host-1",
    "sign-in",
  );
  expect(first).toMatchObject({ kind: "ok", grant: { grant: "early-grant" } });
  expect(countOf("/attach-grant")).toBe(1);
  const grantRequest = network.mock.calls.find(([url]) =>
    url.endsWith("/attach-grant"),
  );
  expect(
    new Headers(grantRequest?.[1].headers).get(
      "x-traycer-environment-standing",
    ),
  ).toBe("1");

  const heard: string[] = [];
  const leg = createWhatwgStreamWebSocketFactory().create(LEG, "interactive");
  leg.onopen = () => heard.push("open");
  leg.onmessage = (event) =>
    heard.push(event.type === "text" ? event.data : event.type);
  leg.onclose = (event) => heard.push(`closed ${event.code}`);
  await vi.waitFor(() => expect(heard).toEqual(["open", "attached"]));
  early.say("later");
  early.close(4_001, "ended");
  expect(heard).toEqual(["open", "attached", "later", "closed 4001"]);
  expect(FakeSocket.made).toHaveLength(1);

  // A second leg needs a grant and a socket of its own.
  await expect(
    mintRelayPassWithHostTokenViaHttp(AUTHN, "host-1", "sign-in"),
  ).resolves.toMatchObject({ grant: { grant: "later" } });
  createWhatwgStreamWebSocketFactory().create(LEG, "interactive");
  await vi.waitFor(() => expect(FakeSocket.made).toHaveLength(2));
});

it("does not hand out a grant whose leg has already ended", async () => {
  begin("host-1");
  await vi.waitFor(() => expect(FakeSocket.made).toHaveLength(1));
  FakeSocket.made[0].close(1_006, "");
  await expect(
    mintRelayPassWithHostTokenViaHttp(AUTHN, "host-1", "sign-in"),
  ).resolves.toMatchObject({ grant: { grant: "later" } });
});

it("closes a leg that the app never takes", async () => {
  begin("host-1");
  await vi.waitFor(() => expect(FakeSocket.made).toHaveLength(1));
  const [early] = FakeSocket.made;
  early.open();
  vi.advanceTimersByTime(20_000);
  expect(early.readyState).toBe(FakeSocket.CLOSED);
});

it("opens one leg when the app asks while the grant is on its way", async () => {
  begin("host-1");
  await expect(
    mintRelayPassWithHostTokenViaHttp(AUTHN, "host-1", "sign-in"),
  ).resolves.toMatchObject({ grant: { grant: "early-grant" } });
  createWhatwgStreamWebSocketFactory().create(LEG, "interactive");
  expect(FakeSocket.made).toHaveLength(1);
});

it("closes its leg when the app comes too late for the grant", async () => {
  begin("host-1");
  await vi.waitFor(() => expect(FakeSocket.made).toHaveLength(1));
  const [early] = FakeSocket.made;
  vi.advanceTimersByTime(20_000);
  await expect(
    mintRelayPassWithHostTokenViaHttp(AUTHN, "host-1", "sign-in"),
  ).resolves.toMatchObject({ grant: { grant: "later" } });
  expect(early.readyState).toBe(FakeSocket.CLOSED);
});
