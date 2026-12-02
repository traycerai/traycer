import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getNegotiatedStreamMethodVersion,
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
  subscribeNegotiatedStreamVersions,
} from "../negotiated-stream-version-registry";

const FEED = "host.notifications.feed.subscribe";

describe("negotiated stream version registry", () => {
  afterEach(() => {
    resetNegotiatedStreamVersions();
    vi.restoreAllMocks();
  });

  it("tells a listener the host of every recording, the same versions again included, until it unsubscribes", () => {
    const heard: string[] = [];
    const unsubscribe = subscribeNegotiatedStreamVersions((hostId) => {
      heard.push(hostId);
    });

    recordNegotiatedStreamMethodVersions(
      "host-b",
      new Map([[FEED, { major: 1, minor: 9 }]]),
    );
    recordNegotiatedStreamMethodVersions(
      "host-b",
      new Map([[FEED, { major: 1, minor: 9 }]]),
    );
    recordNegotiatedStreamMethodVersions(
      "host-c",
      new Map([[FEED, { major: 1, minor: 10 }]]),
    );
    unsubscribe();
    recordNegotiatedStreamMethodVersions("host-b", new Map());

    expect(heard).toEqual(["host-b", "host-b", "host-c"]);
  });

  it("records, and tells later listeners, when a listener throws", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const heardAfter: Array<string | null> = [];
    const releaseThrowing = subscribeNegotiatedStreamVersions(() => {
      throw new Error("listener failed");
    });
    const releaseAfter = subscribeNegotiatedStreamVersions((hostId) => {
      const version = getNegotiatedStreamMethodVersion(hostId, FEED);
      heardAfter.push(version === null ? null : `${version.minor}`);
    });

    recordNegotiatedStreamMethodVersions(
      "host-b",
      new Map([[FEED, { major: 1, minor: 9 }]]),
    );
    releaseThrowing();
    releaseAfter();

    expect(getNegotiatedStreamMethodVersion("host-b", FEED)).toEqual({
      major: 1,
      minor: 9,
    });
    expect(heardAfter).toEqual(["9"]);
    expect(logged).toHaveBeenCalledTimes(1);
  });
});
