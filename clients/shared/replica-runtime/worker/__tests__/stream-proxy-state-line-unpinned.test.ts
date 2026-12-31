/**
 * With the `epic.state.subscribe` pin lifted from the client's served majors,
 * the proxy chooses the state open shape from the actual wire major, even
 * when the client and host both advertise more than one major.
 */
import { describe, expect, it, vi } from "vitest";
import { connect } from "../test-support/stream-proxy-rig";

vi.mock("@traycer-clients/shared/host-transport/served-stream-majors", () => ({
  CLIENT_SERVED_STREAM_MAJORS: { "epic.subscribe": [1] },
}));

describe("stream proxy — epic.state.subscribe with its pin lifted", () => {
  it("passes a v2 state cursor to main intact", () => {
    const { recording, worker } = connect();
    recording.setMethodVersion("epic.state.subscribe", { major: 2, minor: 0 });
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
    recording.setMethodVersion("epic.state.subscribe", { major: 2, minor: 0 });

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

  it("projects the v1 candidate even when both majors are served, then re-declares with the v2 candidate", () => {
    const { recording, worker } = connect();
    const state1 = { authorityEpoch: "epoch-1", position: 7 };
    let state2 = {
      major: 2 as const,
      authorityEpoch: "epoch-1",
      projectedPosition: 11,
    };
    worker.client.subscribeWithParamsProvider(
      "epic.state.subscribe",
      (version) =>
        version?.major === 2
          ? { epicId: "epic-1", resume: state2 }
          : { epicId: "epic-1", resume: state1 },
    );
    const opened = recording.opened()[0];
    if (opened === undefined) throw new Error("state stream did not open");
    expect(opened.initialParams).toEqual({ epicId: "epic-1", resume: state1 });
    expect(opened.paramsProvider).not.toBeNull();

    state2 = { major: 2, authorityEpoch: "epoch-2", projectedPosition: 19 };
    recording.setMethodVersion("epic.state.subscribe", { major: 2, minor: 0 });
    opened.emitStatus("reconnecting", null);
    expect(opened.readParams()).toEqual({ epicId: "epic-1", resume: state2 });

    recording.setMethodVersion("epic.state.subscribe", { major: 1, minor: 7 });
    opened.emitStatus("reconnecting", null);
    expect(opened.readParams()).toEqual({ epicId: "epic-1", resume: state1 });
  });

  it("accepts a static v1 cursor when the actual wire major is v1", () => {
    const { recording, worker } = connect();
    recording.setMethodVersion("epic.state.subscribe", { major: 1, minor: 7 });
    const resume = { authorityEpoch: "epoch-1", position: 7 };
    worker.client.subscribe("epic.state.subscribe", {
      epicId: "epic-1",
      resume,
    });
    expect(recording.opened()[0]?.initialParams).toEqual({
      epicId: "epic-1",
      resume,
    });
  });
});
