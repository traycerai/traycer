import { describe, expect, it } from "vitest";
import {
  pendingLandingIntroAdmitted,
  pendingLandingMarkerMatch,
} from "../pending-landing-marker";

const ACCOUNT = "user-1";

const MARKER = {
  kind: "task",
  badgeColor: null,
  openedAt: 7,
  accountId: ACCOUNT,
  hostId: "host-a",
};

/** What a build that stored a new task's environment wrote into the marker. */
const OLD_SHAPE_MARKER = {
  ...MARKER,
  environment: {
    id: "personal",
    bucket: "personal",
    ownerId: null,
    hostId: null,
  },
  provisional: true,
};

const CONTENT = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }],
};

describe("pendingLandingIntroAdmitted", () => {
  it.each([
    ["a marker", MARKER],
    ["a marker in the shape an older build stored", OLD_SHAPE_MARKER],
  ])("admits %s of the account's own", (_name, intro) => {
    expect(pendingLandingIntroAdmitted(intro, ACCOUNT)).toBe(true);
  });

  it("refuses a marker of another account", () => {
    expect(
      pendingLandingIntroAdmitted(
        { ...OLD_SHAPE_MARKER, accountId: "user-2" },
        ACCOUNT,
      ),
    ).toBe(false);
  });

  it("refuses a marker with a field nothing reads, which a read would drop", () => {
    expect(
      pendingLandingIntroAdmitted({ ...MARKER, extra: true }, ACCOUNT),
    ).toBe(false);
  });
});

describe("pendingLandingMarkerMatch", () => {
  function pendingWith(intro: unknown): Readonly<Record<string, unknown>> {
    return { intro };
  }

  it("matches the marker an older build stored in a pending send with the one kept beside its text", () => {
    expect(
      pendingLandingMarkerMatch(
        pendingWith(OLD_SHAPE_MARKER),
        null,
        { content: CONTENT, intro: OLD_SHAPE_MARKER },
        ACCOUNT,
      ),
    ).toBe(true);
  });

  it("does not match a marker that differs from the pending send's", () => {
    expect(
      pendingLandingMarkerMatch(
        pendingWith(OLD_SHAPE_MARKER),
        null,
        { content: CONTENT, intro: MARKER },
        ACCOUNT,
      ),
    ).toBe(false);
  });
});
