import { afterEach, describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { STATUS_ONLY_FLOOR_MANIFEST } from "@traycer/protocol/host/status-only-floor";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  hostRunsOlderTraycer,
  isOlderComputerChat,
  olderComputerNotice,
} from "@/lib/bots-in-tasks/older-computer";

const HOST = "host-other";

afterEach(resetNegotiatedManifests);

describe("hostRunsOlderTraycer", () => {
  it("knows nothing of a host it has not shaken hands with", () => {
    expect(hostRunsOlderTraycer(HOST)).toBe(false);
  });

  it("reads a full handshake with no chat labels as an older Traycer", () => {
    recordNegotiatedHostMethods(HOST, ["epic.status.subscribe"]);

    expect(hostRunsOlderTraycer(HOST)).toBe(true);
  });

  it("reads a host built from this tree as not older", () => {
    recordNegotiatedHostMethods(HOST, Object.keys(hostRpcRegistry));

    expect(hostRunsOlderTraycer(HOST)).toBe(false);
  });

  it("reads a status-only answer, from a host far newer than this app, as not older", () => {
    recordNegotiatedHostManifest(HOST, STATUS_ONLY_FLOOR_MANIFEST);

    expect(hostRunsOlderTraycer(HOST)).toBe(false);
  });
});

describe("isOlderComputerChat", () => {
  const OLDER = {
    live: true,
    laneHostId: "host-task",
    chatHostId: HOST,
    mayAct: true,
    hostRunsOlder: true,
  };

  it("holds for a live chat the person may act on, on an older computer other than the task's", () => {
    expect(isOlderComputerChat(OLDER)).toBe(true);
  });

  it.each([
    ["a published copy", { live: false }],
    ["no task session host", { laneHostId: null }],
    ["the task session's own host", { laneHostId: HOST }],
    ["someone who may not act on it", { mayAct: false }],
    ["a host not known to be older", { hostRunsOlder: false }],
  ] as const)("does not hold for %s", (_what, change) => {
    expect(isOlderComputerChat({ ...OLDER, ...change })).toBe(false);
  });
});

describe("olderComputerNotice", () => {
  it("names the computer, and says another computer when it has no name", () => {
    expect(olderComputerNotice("Studio Mac")).toBe(
      "This chat is on Studio Mac, which runs an older Traycer. Update Traycer there to use it from here.",
    );
    expect(olderComputerNotice(null)).toBe(
      "This chat is on another computer, which runs an older Traycer. Update Traycer there to use it from here.",
    );
  });
});
