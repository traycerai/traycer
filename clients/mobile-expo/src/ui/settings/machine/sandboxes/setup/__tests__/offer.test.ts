import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { fakeRemote } from "../../../../../create/__tests__/fake-remote";
import { createAccountReads } from "../../../../accountReads";
import { sandboxServiceOf } from "../../service";
import { setupStoreOf } from "../store";

vi.mock("@react-navigation/native", () => ({}));
vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
}));
vi.mock("../../../../../../native/iap", () => ({
  readIapKey: null,
  iapProxyToken: async () => null,
}));
// It also draws the settings pages.
vi.mock("../../../../controls", () => ({ rpc: vi.fn() }));
// Its hosts and environments are not read here.
vi.mock("../../../fleet", () => ({
  fleetOf: () => ({ sandboxes: { peek: () => () => undefined } }),
}));

const repository = { owner: "acme", repo: "app" };
const other = { owner: "acme", repo: "site" };
const setup = { enabled: true, turnOnCount: 3 };
const watcher = () => undefined;

/** What the account service has been told, and whether it answers. */
let service: { up: boolean; readonly declined: Set<string> };
let asked: string[];

beforeEach(() => {
  vi.useFakeTimers();
  service = { up: true, declined: new Set() };
  asked = [];
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
    const operation = String(url).split("/").at(-1);
    assert(operation !== undefined);
    // No setup on any system, so no builds are read either.
    if (operation === "settings") return new Response("{}", { status: 404 });
    asked.push(operation);
    if (!service.up) return new Response("{}", { status: 503 });
    const { repo } = JSON.parse(String(init.body)).repository;
    if (operation === "decline") service.declined.add(repo);
    return Response.json({ setup, declined: service.declined.has(repo) });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function opened() {
  const store = setupStoreOf(
    sandboxServiceOf({
      name: "Test computer",
      account: null,
      pool: () => null,
      remote: fakeRemote(0).remote,
      accountReads: createAccountReads(
        "https://auth.example.test",
        () => "token",
        new AbortController().signal,
      ),
      tasks: async () => [],
      chats: async () => [],
      copies: () => null,
      open: () => {
        throw new Error("Not opened here");
      },
      dispose: () => undefined,
    }),
    "environment-1",
  );
  assert(store !== null);
  return store;
}

it("asks about an offer until it is answered, then leaves it", async () => {
  service.up = false;
  const offer = opened().offer("linux", repository, 3);
  offer.subscribe(watcher);
  await vi.advanceTimersByTimeAsync(0);
  expect(offer.getSnapshot()).toMatchObject({ data: null, failed: true });

  service.up = true;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(offer.getSnapshot().data).toEqual({
    value: { setup, declined: false },
  });
  asked = [];
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(asked).toEqual([]);
});

it("shares one offer per system, repository and turn-on", () => {
  const store = opened();
  const offer = store.offer("linux", repository, 3);
  expect(store.offer("linux", { ...repository }, 3)).toBe(offer);
  expect(store.offer("windows", repository, 3)).not.toBe(offer);
  expect(store.offer("linux", other, 3)).not.toBe(offer);
  expect(store.offer("linux", repository, 4)).not.toBe(offer);
});

it("reads every offer again once one was declined", async () => {
  const store = opened();
  const offers = [
    store.offer("linux", repository, 3),
    store.offer("windows", repository, 3),
    store.offer("linux", other, 3),
  ];
  for (const offer of offers) offer.subscribe(watcher);
  await vi.advanceTimersByTimeAsync(0);
  asked = [];

  expect(await store.decline(repository, 3)).toBe(true);
  expect(asked).toEqual(["decline", ...offers.map(() => "read-decline")]);
  expect(
    offers.map((offer) => offer.getSnapshot().data?.value?.declined),
  ).toEqual([true, true, false]);
});

it("keeps an offer whose decline did not go through", async () => {
  const store = opened();
  const offer = store.offer("linux", repository, 3);
  offer.subscribe(watcher);
  await vi.advanceTimersByTimeAsync(0);

  service.up = false;
  expect(await store.decline(repository, 3)).toBe(false);
  expect(offer.getSnapshot().data?.value?.declined).toBe(false);
});
