import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { webConnectorAttemptsKey } from "@traycer-clients/shared/auth/web-session/connector-attempts";
import type { ConnectorAttemptRecord } from "@traycer-clients/shared/platform/connector-return";
import { WebConnectorReturnStore } from "../src/web-connector-return-store";

const SCOPE = { userId: "user-1", familyId: "family-1" };

function record(expiresAtMs: number): ConnectorAttemptRecord {
  return {
    attemptId: "11111111-1111-4111-8111-111111111111",
    verifier: "A".repeat(43),
    environmentId: "env-1",
    provider: "slack",
    selection: {
      catalogueId: "slack",
      part: "events",
      offer: { tools: null, events: "disconnected" },
      actionSnapshot: { tools: null, install: null },
      serverId: null,
    },
    phaseId: null,
    expiresAtMs,
    copies: 0,
  };
}

describe("the website's connector attempts", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("finds an attempt again after a reload, under a key the sign-out clean-up knows", async () => {
    const saved = record(Date.now() + 60_000);
    await new WebConnectorReturnStore().save(SCOPE, record(Date.now() + 1));
    await new WebConnectorReturnStore().save(SCOPE, saved);

    await expect(new WebConnectorReturnStore().restore(SCOPE)).resolves.toEqual(
      [saved],
    );
    expect(Object.keys(sessionStorage)).toEqual([
      webConnectorAttemptsKey("user-1", "family-1"),
    ]);
  });

  it.each([
    ["another person", { userId: "user-2", familyId: "family-1" }],
    ["another sign-in", { userId: "user-1", familyId: "family-2" }],
  ])("shows nothing to %s", async (_name, other) => {
    const store = new WebConnectorReturnStore();
    await store.save(SCOPE, record(Date.now() + 60_000));

    await expect(store.restore(other)).resolves.toEqual([]);
  });

  // A second approval moves the deadline on the server only, and the app asks
  // about the attempt with the verifier kept here.
  it("keeps an attempt past its saved deadline while the server may still hold it", async () => {
    vi.useFakeTimers();
    const saved = record(Date.now() + 600_000);
    await new WebConnectorReturnStore().save(SCOPE, saved);

    vi.advanceTimersByTime(660_000);
    await expect(new WebConnectorReturnStore().restore(SCOPE)).resolves.toEqual(
      [saved],
    );

    vi.advanceTimersByTime(1_800_000);
    await expect(new WebConnectorReturnStore().restore(SCOPE)).resolves.toEqual(
      [],
    );
    expect(Object.keys(sessionStorage)).toEqual([]);
  });

  it("drops an earlier sign-in's attempts at a signed-in start", async () => {
    const store = new WebConnectorReturnStore();
    await store.save(SCOPE, record(Date.now() + 60_000));

    await store.restore({ userId: "user-1", familyId: "family-2" });

    expect(Object.keys(sessionStorage)).toEqual([]);
  });

  it("removes an ended attempt", async () => {
    const store = new WebConnectorReturnStore();
    const saved = record(Date.now() + 60_000);
    await store.save(SCOPE, saved);

    await store.remove(SCOPE, saved.attemptId);

    await expect(store.restore(SCOPE)).resolves.toEqual([]);
    expect(Object.keys(sessionStorage)).toEqual([]);
  });

  it("keeps attempts in memory when the browser refuses its storage", async () => {
    for (const method of ["getItem", "setItem", "removeItem"] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException("blocked", "SecurityError");
      });
    }
    const store = new WebConnectorReturnStore();
    const saved = record(Date.now() + 60_000);

    await store.save(SCOPE, saved);
    await expect(store.restore(SCOPE)).resolves.toEqual([saved]);

    await store.remove(SCOPE, saved.attemptId);
    await expect(store.restore(SCOPE)).resolves.toEqual([]);
  });
});
