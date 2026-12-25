import { describe, expect, it } from "vitest";
import {
  pendingLandingConfirmedUnclaimedRecord,
  pendingLandingIssueRecord,
} from "@/lib/sandboxes/pending-landing-issue-record";
import { pendingLandingReturnRecord } from "@/lib/sandboxes/pending-landing-return-record";
import { pendingSend } from "@/lib/sandboxes/__tests__/pending-send-fixtures";

const source = {
  draftId: "draft-1",
  windowId: "window-1",
  ownershipEpoch: null,
  clearRevision: 4,
};
const unissued = pendingSend({
  userId: "user-1",
  epicConfirmed: false,
  dispatch: null,
  landingSource: source,
});

const READERS = [
  {
    name: "the unissued handoff",
    record: unissued,
    read: (text: string) =>
      pendingLandingIssueRecord(text, "send-1", "user-1", 4),
  },
  {
    name: "the confirmed, unclaimed handoff",
    record: { ...unissued, epicConfirmed: true },
    read: (text: string) =>
      pendingLandingConfirmedUnclaimedRecord(text, "send-1", "user-1", 4),
  },
  {
    name: "the return",
    record: {
      ...unissued,
      returnRequested: { saveInDrafts: true, destination: null },
    },
    read: (text: string) =>
      pendingLandingReturnRecord(text, "send-1", "user-1"),
  },
];

describe.each(READERS)("the no-account mark on $name", ({ record, read }) => {
  it("admits a record without it, or with it set to true", () => {
    expect(read(JSON.stringify(record))).not.toBeNull();
    expect(
      read(JSON.stringify({ ...record, accountFollowsDefault: true }))?.raw
        .accountFollowsDefault,
    ).toBe(true);
  });

  it.each([false, "true"])("refuses the mark set to %j", (mark) => {
    expect(
      read(JSON.stringify({ ...record, accountFollowsDefault: mark })),
    ).toBeNull();
  });
});
