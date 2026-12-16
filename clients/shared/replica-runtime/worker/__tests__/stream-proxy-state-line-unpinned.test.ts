/**
 * With the `epic.state.subscribe` pin lifted from the client's served majors,
 * the proxy parses that method's opens at the canonical line the client then
 * advertises (`@2`). The line a handshake negotiates can still be lower, when
 * a host serves only a lower major; this pins the line the proxy parses at.
 */
import { describe, expect, it, vi } from "vitest";
import { connect } from "../test-support/stream-proxy-rig";

vi.mock("@traycer-clients/shared/host-transport/served-stream-majors", () => ({
  CLIENT_SERVED_STREAM_MAJORS: { "epic.subscribe": [1] },
}));

describe("stream proxy — epic.state.subscribe with its pin lifted", () => {
  it("passes a v2 state cursor to main intact", () => {
    const { recording, worker } = connect();
    const resume = {
      major: 2,
      authorityEpoch: "epoch-1",
      projectedPosition: 7,
    } as const;

    worker.client.subscribe("epic.state.subscribe", {
      epicId: "epic-1",
      resume,
    });

    expect(recording.opened()).toHaveLength(1);
    expect(recording.opened()[0]?.initialParams).toEqual({
      epicId: "epic-1",
      resume,
    });
  });

  it("refuses a v1 state cursor at main, opening no session", () => {
    const { recording, worker } = connect();

    // The sync fake bridge carries main's parse failure back to this call, so
    // it is caught here to let the test go on; in production the bridge is
    // async and the call never throws. What holds in both is that main opens
    // no session.
    expect(() =>
      worker.client.subscribe("epic.state.subscribe", {
        epicId: "epic-1",
        resume: { authorityEpoch: "epoch-1", position: 7 },
      }),
    ).toThrow();

    expect(recording.opened()).toHaveLength(0);
  });
});
