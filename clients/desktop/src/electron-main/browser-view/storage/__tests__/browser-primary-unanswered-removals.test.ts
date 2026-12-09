// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: (): string => "" },
}));

vi.mock("../../../app/logger", () => ({
  log: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  describeLogError: (error: unknown) => String(error),
}));

import {
  type BrowserPrimaryNamedRemoval,
  clearUnansweredPrimaryRemovals,
  initBrowserPrimaryUnansweredRemovals,
  recordUnansweredPrimaryRemoval,
  retireUnansweredPrimaryRemoval,
  unansweredPrimaryRemovals,
} from "../browser-primary-unanswered-removals";

let directory = "";
let filePath = "";

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "traycer-primary-removals-"));
  filePath = join(directory, "browser-primary-unanswered-removals.json");
  await initBrowserPrimaryUnansweredRemovals(filePath);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function signOut(
  removalId: string,
  issuedAt: number,
): BrowserPrimaryNamedRemoval {
  return {
    removalId,
    delta: {
      domain: "example.com",
      cookies: [],
      removedKeys: [
        {
          domain: "example.com",
          name: "sid",
          path: "/",
          valueDigest: "digest-of-sid",
          withinRemovalGrace: false,
        },
      ],
      issuedAt,
    },
  };
}

describe("a home's unanswered removals from this desktop's own jar", () => {
  it("are kept across a restart, oldest first, until the home answers each", async () => {
    await recordUnansweredPrimaryRemoval({
      userId: "user-a",
      hostId: "host-1",
      removal: signOut("first", 1),
    });
    await recordUnansweredPrimaryRemoval({
      userId: "user-a",
      hostId: "host-1",
      removal: signOut("second", 2),
    });
    await recordUnansweredPrimaryRemoval({
      userId: "user-a",
      hostId: "host-2",
      removal: signOut("other-home", 3),
    });

    await initBrowserPrimaryUnansweredRemovals(filePath);
    expect(unansweredPrimaryRemovals("user-a", "host-1")).toEqual([
      signOut("first", 1),
      signOut("second", 2),
    ]);
    expect(unansweredPrimaryRemovals("user-a", "host-2")).toEqual([
      signOut("other-home", 3),
    ]);
    expect(unansweredPrimaryRemovals("user-b", "host-1")).toEqual([]);

    await retireUnansweredPrimaryRemoval("user-a", "host-1", "first");
    await initBrowserPrimaryUnansweredRemovals(filePath);
    expect(unansweredPrimaryRemovals("user-a", "host-1")).toEqual([
      signOut("second", 2),
    ]);
  });

  it("keep at most 1,024 for a home, the oldest going first", async () => {
    const full = Array.from({ length: 1_024 }, (_, index) => ({
      userId: "user-a",
      hostId: "host-1",
      removalId: `removal-${index}`,
      domain: "example.com",
      removedKeys: signOut("", 0).delta.removedKeys,
      issuedAt: index,
    }));
    await writeFile(filePath, JSON.stringify({ removals: full }), "utf8");
    await initBrowserPrimaryUnansweredRemovals(filePath);

    await recordUnansweredPrimaryRemoval({
      userId: "user-a",
      hostId: "host-1",
      removal: signOut("removal-1024", 1_024),
    });
    await recordUnansweredPrimaryRemoval({
      userId: "user-a",
      hostId: "host-2",
      removal: signOut("other-home", 0),
    });

    const kept = unansweredPrimaryRemovals("user-a", "host-1").map(
      (removal) => removal.removalId,
    );
    expect(kept).toHaveLength(1_024);
    expect([kept[0], kept.at(-1)]).toEqual(["removal-1", "removal-1024"]);
    expect(unansweredPrimaryRemovals("user-a", "host-2")).toEqual([
      signOut("other-home", 0),
    ]);
  });

  it("all go when local app state is cleared", async () => {
    await recordUnansweredPrimaryRemoval({
      userId: "user-a",
      hostId: "host-1",
      removal: signOut("first", 1),
    });

    await clearUnansweredPrimaryRemovals();
    await initBrowserPrimaryUnansweredRemovals(filePath);

    expect(unansweredPrimaryRemovals("user-a", "host-1")).toEqual([]);
  });
});
