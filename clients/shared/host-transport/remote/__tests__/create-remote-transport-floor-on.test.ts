import { NOISE_SUITE_V2 } from "@traycer/protocol/crypto/noise";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pqKeyWire } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { clearHostKeyPinStore } from "../../../host-client/host-key-pin";
import { retireAllRemoteSessions } from "../active-remote-sessions";
import { dialerFor, stubGrants, WAIT } from "./floor-dial-fixture";
import { emptyStreamRegistry, FakeRelayHost } from "./fake-relay-host";

describe("with APP_BUILD_PQ_FLOOR true", () => {
  afterEach(() => {
    retireAllRemoteSessions();
    clearHostKeyPinStore();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("a computer with no key is not dialled at all: no transport, no grant request, no socket", () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const relay = new FakeRelayHost();

    expect(
      dialerFor(relay, "host-floor-on-keyless", emptyStreamRegistry).build(
        null,
      ),
    ).toBeNull();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(relay.firstMessageLengths).toEqual([]);
  });

  it("a computer with a key is dialled with the new handshake only; after its K is held, a row with no K starts a fresh dial with the held K, and an unusable K is never dialled", async () => {
    stubGrants();
    const relay = new FakeRelayHost();
    const dialer = dialerFor(relay, "host-floor-on-keyed", emptyStreamRegistry);
    const first = dialer.build(relay.hostPqPublicKeyWire);
    if (first === null)
      throw new Error("expected the keyed host to be dialable");
    first.session.start();
    await vi.waitFor(() => {
      expect(first.session.isReady()).toBe(true);
    }, WAIT);
    expect(relay.firstMessageLengths).toEqual([2384]);
    expect(first.session.noiseSuite()).toBe(NOISE_SUITE_V2);

    // Drop the warm session so the next build cannot adopt it.
    first.session.close();
    retireAllRemoteSessions();

    const afterNull = dialer.build(null);
    if (afterNull === null)
      throw new Error("expected the held K to make the row dialable");
    afterNull.session.start();
    await vi.waitFor(() => {
      expect(afterNull.session.isReady()).toBe(true);
    }, WAIT);
    expect(relay.firstMessageLengths).toEqual([2384, 2384]);
    expect(afterNull.session.noiseSuite()).toBe(NOISE_SUITE_V2);

    expect(dialer.build(pqKeyWire("x").slice(0, 100))).toBeNull();
    expect(relay.firstMessageLengths).toEqual([2384, 2384]);

    afterNull.session.close();
  });
});
