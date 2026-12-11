import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getNegotiatedStreamMethodVersion,
  getNegotiatedStreamMethodVersions,
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
  subscribeNegotiatedStreamVersions,
} from "../negotiated-stream-version-registry";

const FEED = "host.notifications.feed.subscribe";
const OTHER = "host.other.subscribe";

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

  it("keeps the stored map and its entries when the same versions are recorded again, and still tells the listener", () => {
    const heard: string[] = [];
    const unsubscribe = subscribeNegotiatedStreamVersions((hostId) => {
      heard.push(hostId);
    });
    recordNegotiatedStreamMethodVersions(
      "host-b",
      new Map([[FEED, { major: 1, minor: 9 }]]),
    );
    const map = getNegotiatedStreamMethodVersions("host-b");
    const entry = getNegotiatedStreamMethodVersion("host-b", FEED);

    recordNegotiatedStreamMethodVersions(
      "host-b",
      new Map([[FEED, { major: 1, minor: 9 }]]),
    );

    expect(getNegotiatedStreamMethodVersions("host-b")).toBe(map);
    expect(getNegotiatedStreamMethodVersion("host-b", FEED)).toBe(entry);
    expect(heard).toEqual(["host-b", "host-b"]);
    unsubscribe();
  });

  it.each([
    {
      change: "a minor bump",
      next: new Map([[FEED, { major: 1, minor: 10 }]]),
    },
    {
      change: "a major change",
      next: new Map([[FEED, { major: 2, minor: 9 }]]),
    },
    {
      change: "an added method",
      next: new Map([
        [FEED, { major: 1, minor: 9 }],
        [OTHER, { major: 1, minor: 0 }],
      ]),
    },
    {
      change: "a removed method",
      next: new Map<string, { major: number; minor: number }>(),
    },
  ])("replaces the stored map for $change", ({ next }) => {
    recordNegotiatedStreamMethodVersions(
      "host-b",
      new Map([[FEED, { major: 1, minor: 9 }]]),
    );
    const before = getNegotiatedStreamMethodVersions("host-b");

    recordNegotiatedStreamMethodVersions("host-b", next);

    const after = getNegotiatedStreamMethodVersions("host-b");
    expect(after).not.toBe(before);
    expect(after).toEqual(next);
    // The map a reader already holds is not changed under it.
    expect(before).toEqual(new Map([[FEED, { major: 1, minor: 9 }]]));
  });

  it("leaves another host's map alone", () => {
    recordNegotiatedStreamMethodVersions(
      "host-b",
      new Map([[FEED, { major: 1, minor: 9 }]]),
    );
    recordNegotiatedStreamMethodVersions(
      "host-c",
      new Map([[FEED, { major: 1, minor: 4 }]]),
    );
    const hostC = getNegotiatedStreamMethodVersions("host-c");

    recordNegotiatedStreamMethodVersions(
      "host-b",
      new Map([[FEED, { major: 1, minor: 10 }]]),
    );

    expect(getNegotiatedStreamMethodVersions("host-c")).toBe(hostC);
    expect(getNegotiatedStreamMethodVersion("host-c", FEED)).toEqual({
      major: 1,
      minor: 4,
    });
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
