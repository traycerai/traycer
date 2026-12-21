import { describe, expect, it } from "vitest";
import {
  devicePreferenceOperationKey,
  devicePreferenceOperationSchema,
} from "../device-preference-operations";
import {
  applyDraftEntryOperation,
  COMPOSER_DRAFTS_KEY,
  INTERVIEW_DRAFTS_KEY,
  isStampedDraftKey,
  NEW_CONVERSATION_DRAFTS_KEY,
  parseStampedDraftKey,
  recordHasUnstampedDrafts,
  recordOwnerlessClaim,
  stampDraftKey,
  stateHasUnstampedDrafts,
  stateOwnerlessClaim,
  stripDraftKeyOwner,
  type ClaimableDraftRecordKey,
} from "../draft-entry-operations";
import type { PreferenceFieldRecord } from "../preference-field-edits";

const ACCT_A = "acct-a";
const ACCT_B = "acct-b";

function asRecord(state: PreferenceFieldRecord): PreferenceFieldRecord {
  return { version: 3, state };
}

function claimOp(record: ClaimableDraftRecordKey, owner: string) {
  return {
    kind: "drafts-claim-ownerless" as const,
    record,
    owner,
  };
}

describe("draft-owner-operations", () => {
  it("encodes special characters in owner id and round-trips stamp helpers", () => {
    const owner = "acct/a@org:1 test";
    const key = "epic-1:chat-2";

    const stamped = stampDraftKey(owner, key);
    expect(stamped).toBe("@acct%2Fa%40org%3A1%20test/epic-1:chat-2");
    expect(isStampedDraftKey(stamped)).toBe(true);
    expect(parseStampedDraftKey(stamped)).toEqual({ owner, key });
    expect(stripDraftKeyOwner(stamped)).toBe(key);

    expect(isStampedDraftKey(key)).toBe(false);
    expect(parseStampedDraftKey(key)).toBeNull();
    expect(stripDraftKeyOwner(key)).toBe(key);

    expect(isStampedDraftKey("@only-owner")).toBe(false);
    expect(parseStampedDraftKey("@only-owner")).toBeNull();
    expect(parseStampedDraftKey("@/epic-1:chat-2")).toBeNull();
    expect(parseStampedDraftKey("@%E0%A4%A/epic-1:chat-2")).toBeNull();
  });

  it("maps devicePreferenceOperationKey and parses drafts-claim-ownerless schema", () => {
    const parsed = devicePreferenceOperationSchema.parse(
      claimOp(COMPOSER_DRAFTS_KEY, ACCT_A),
    );
    expect(parsed).toEqual(claimOp(COMPOSER_DRAFTS_KEY, ACCT_A));
    expect(devicePreferenceOperationKey(parsed)).toBe(COMPOSER_DRAFTS_KEY);

    expect(
      devicePreferenceOperationKey(
        devicePreferenceOperationSchema.parse(
          claimOp(NEW_CONVERSATION_DRAFTS_KEY, ACCT_A),
        ),
      ),
    ).toBe(NEW_CONVERSATION_DRAFTS_KEY);
    expect(
      devicePreferenceOperationKey(
        devicePreferenceOperationSchema.parse(
          claimOp(INTERVIEW_DRAFTS_KEY, ACCT_A),
        ),
      ),
    ).toBe(INTERVIEW_DRAFTS_KEY);

    expect(
      devicePreferenceOperationSchema.safeParse({
        kind: "drafts-claim-ownerless",
        record: COMPOSER_DRAFTS_KEY,
        owner: "",
      }).success,
    ).toBe(false);
  });

  it("detects unstamped drafts and ownerless claim markers on state and record", () => {
    expect(stateOwnerlessClaim(null)).toBeNull();
    expect(stateOwnerlessClaim({})).toBeNull();
    expect(stateOwnerlessClaim({ ownerlessClaim: "" })).toBeNull();
    expect(stateOwnerlessClaim({ ownerlessClaim: ACCT_A })).toBe(ACCT_A);
    expect(recordOwnerlessClaim(null)).toBeNull();
    expect(recordOwnerlessClaim(asRecord({ ownerlessClaim: ACCT_B }))).toBe(
      ACCT_B,
    );

    const stampedOnlyComposer = asRecord({
      drafts: { [stampDraftKey(ACCT_A, "e:c")]: { draftId: "d1" } },
      pendingSubmittedDraftDeletes: {
        [stampDraftKey(ACCT_A, "d2")]: { hostId: "h1" },
      },
      canvasByWindow: {
        w1: { [stampDraftKey(ACCT_A, "e:c")]: { annotations: [] } },
      },
      draftSlotsByAddress: {
        [stampDraftKey(ACCT_A, "e:c")]: { draftId: "d1", used: true },
      },
    });
    expect(
      recordHasUnstampedDrafts(stampedOnlyComposer, COMPOSER_DRAFTS_KEY),
    ).toBe(false);

    expect(
      stateHasUnstampedDrafts(
        { drafts: { "e:c": { draftId: "u1" } } },
        COMPOSER_DRAFTS_KEY,
      ),
    ).toBe(true);
    expect(
      stateHasUnstampedDrafts(
        { pendingSubmittedDraftDeletes: { d9: { hostId: "h1" } } },
        COMPOSER_DRAFTS_KEY,
      ),
    ).toBe(true);
    expect(
      stateHasUnstampedDrafts(
        { canvasByWindow: { w1: { "e:c": { annotations: [] } } } },
        COMPOSER_DRAFTS_KEY,
      ),
    ).toBe(true);
    expect(
      stateHasUnstampedDrafts(
        { draftSlotsByAddress: { "e:c": { draftId: "u1" } } },
        COMPOSER_DRAFTS_KEY,
      ),
    ).toBe(true);

    expect(
      stateHasUnstampedDrafts(
        { draftPatchesByEpicId: { "epic-1": { draftId: "n1" } } },
        NEW_CONVERSATION_DRAFTS_KEY,
      ),
    ).toBe(true);
    expect(
      stateHasUnstampedDrafts(
        {
          draftPatchesByEpicId: {
            [stampDraftKey(ACCT_A, "epic-1")]: { draftId: "n1" },
          },
          draftSlotsByAddress: {
            [stampDraftKey(ACCT_A, "epic-1")]: { draftId: "n1" },
          },
        },
        NEW_CONVERSATION_DRAFTS_KEY,
      ),
    ).toBe(false);

    expect(
      stateHasUnstampedDrafts(
        { drafts: { "epic-1:chat-1:block-1": { draftId: "i1" } } },
        INTERVIEW_DRAFTS_KEY,
      ),
    ).toBe(true);
    expect(
      stateHasUnstampedDrafts(
        {
          drafts: {
            [stampDraftKey(ACCT_A, "epic-1:chat-1:block-1")]: { draftId: "i1" },
          },
        },
        INTERVIEW_DRAFTS_KEY,
      ),
    ).toBe(false);
  });

  it("claims unstamped composer rows across all maps while keeping other owners intact", () => {
    const record = asRecord({
      drafts: {
        "epic-1:chat-1": { draftId: "u-draft", text: "unstamped" },
        [stampDraftKey(ACCT_B, "epic-1:chat-1")]: {
          draftId: "b-draft",
          text: "b-kept",
        },
      },
      pendingSubmittedDraftDeletes: {
        "delete-u": { hostId: "host-1" },
        [stampDraftKey(ACCT_B, "delete-b")]: { hostId: "host-2" },
      },
      canvasByWindow: {
        w1: {
          "epic-1:chat-1": { annotations: ["ann-u"] },
          [stampDraftKey(ACCT_B, "epic-1:chat-1")]: { annotations: ["ann-b"] },
        },
      },
      draftSlotsByAddress: {
        "epic-1:chat-slot": { draftId: "u-slot", used: true },
        [stampDraftKey(ACCT_B, "epic-1:chat-slot")]: {
          draftId: "b-slot",
          used: true,
        },
      },
    });

    const next = applyDraftEntryOperation(
      record,
      claimOp(COMPOSER_DRAFTS_KEY, ACCT_A),
    );
    expect(next).not.toBeNull();
    expect(recordOwnerlessClaim(next)).toBe(ACCT_A);
    expect(recordHasUnstampedDrafts(next, COMPOSER_DRAFTS_KEY)).toBe(false);
    expect(next?.state).toEqual({
      ownerlessClaim: ACCT_A,
      drafts: {
        [stampDraftKey(ACCT_A, "epic-1:chat-1")]: {
          draftId: "u-draft",
          text: "unstamped",
        },
        [stampDraftKey(ACCT_B, "epic-1:chat-1")]: {
          draftId: "b-draft",
          text: "b-kept",
        },
      },
      pendingSubmittedDraftDeletes: {
        [stampDraftKey(ACCT_A, "delete-u")]: { hostId: "host-1" },
        [stampDraftKey(ACCT_B, "delete-b")]: { hostId: "host-2" },
      },
      canvasByWindow: {
        w1: {
          [stampDraftKey(ACCT_A, "epic-1:chat-1")]: { annotations: ["ann-u"] },
          [stampDraftKey(ACCT_B, "epic-1:chat-1")]: { annotations: ["ann-b"] },
        },
      },
      draftSlotsByAddress: {
        [stampDraftKey(ACCT_A, "epic-1:chat-slot")]: {
          draftId: "u-slot",
          used: true,
        },
        [stampDraftKey(ACCT_B, "epic-1:chat-slot")]: {
          draftId: "b-slot",
          used: true,
        },
      },
    });
  });

  it("claims unstamped new-conversation and interview rows while leaving other owners untouched", () => {
    const newChatNext = applyDraftEntryOperation(
      asRecord({
        draftPatchesByEpicId: {
          "epic-1": { draftId: "u-nc" },
          [stampDraftKey(ACCT_B, "epic-1")]: { draftId: "b-nc" },
        },
        draftSlotsByAddress: {
          "epic-2": { draftId: "u-slot" },
          [stampDraftKey(ACCT_B, "epic-2")]: { draftId: "b-slot" },
        },
      }),
      claimOp(NEW_CONVERSATION_DRAFTS_KEY, ACCT_A),
    );
    expect(newChatNext?.state).toEqual({
      ownerlessClaim: ACCT_A,
      draftPatchesByEpicId: {
        [stampDraftKey(ACCT_A, "epic-1")]: { draftId: "u-nc" },
        [stampDraftKey(ACCT_B, "epic-1")]: { draftId: "b-nc" },
      },
      draftSlotsByAddress: {
        [stampDraftKey(ACCT_A, "epic-2")]: { draftId: "u-slot" },
        [stampDraftKey(ACCT_B, "epic-2")]: { draftId: "b-slot" },
      },
    });

    const interviewNext = applyDraftEntryOperation(
      asRecord({
        drafts: {
          "epic-1:chat-1:block-1": { draftId: "u-iv" },
          [stampDraftKey(ACCT_B, "epic-1:chat-1:block-1")]: {
            draftId: "b-iv",
          },
        },
      }),
      claimOp(INTERVIEW_DRAFTS_KEY, ACCT_A),
    );
    expect(interviewNext?.state).toEqual({
      ownerlessClaim: ACCT_A,
      drafts: {
        [stampDraftKey(ACCT_A, "epic-1:chat-1:block-1")]: { draftId: "u-iv" },
        [stampDraftKey(ACCT_B, "epic-1:chat-1:block-1")]: { draftId: "b-iv" },
      },
    });
  });

  it("never overwrites an existing stamped row of the claiming owner with an unstamped row", () => {
    const composerNext = applyDraftEntryOperation(
      asRecord({
        drafts: {
          "epic-1:chat-1": { draftId: "old-u", text: "stale" },
          [stampDraftKey(ACCT_A, "epic-1:chat-1")]: {
            draftId: "new-a",
            text: "fresh-a",
          },
        },
        pendingSubmittedDraftDeletes: {
          "del-1": { hostId: "old-host" },
          [stampDraftKey(ACCT_A, "del-1")]: { hostId: "fresh-host" },
        },
        canvasByWindow: {
          w1: {
            "epic-1:chat-1": { annotations: ["stale"] },
            [stampDraftKey(ACCT_A, "epic-1:chat-1")]: {
              annotations: ["fresh"],
            },
          },
        },
        draftSlotsByAddress: {
          "epic-1:chat-slot": { draftId: "old-slot" },
          [stampDraftKey(ACCT_A, "epic-1:chat-slot")]: {
            draftId: "fresh-slot",
          },
        },
      }),
      claimOp(COMPOSER_DRAFTS_KEY, ACCT_A),
    );
    expect(composerNext?.state).toEqual({
      ownerlessClaim: ACCT_A,
      drafts: {
        [stampDraftKey(ACCT_A, "epic-1:chat-1")]: {
          draftId: "new-a",
          text: "fresh-a",
        },
      },
      pendingSubmittedDraftDeletes: {
        [stampDraftKey(ACCT_A, "del-1")]: { hostId: "fresh-host" },
      },
      canvasByWindow: {
        w1: {
          [stampDraftKey(ACCT_A, "epic-1:chat-1")]: { annotations: ["fresh"] },
        },
      },
      draftSlotsByAddress: {
        [stampDraftKey(ACCT_A, "epic-1:chat-slot")]: { draftId: "fresh-slot" },
      },
    });

    const newChatNext = applyDraftEntryOperation(
      asRecord({
        draftPatchesByEpicId: {
          "epic-1": { draftId: "stale-nc" },
          [stampDraftKey(ACCT_A, "epic-1")]: { draftId: "fresh-nc" },
        },
      }),
      claimOp(NEW_CONVERSATION_DRAFTS_KEY, ACCT_A),
    );
    expect(newChatNext?.state).toEqual({
      ownerlessClaim: ACCT_A,
      draftPatchesByEpicId: {
        [stampDraftKey(ACCT_A, "epic-1")]: { draftId: "fresh-nc" },
      },
    });

    const interviewNext = applyDraftEntryOperation(
      asRecord({
        drafts: {
          "epic-1:chat-1:block-1": { draftId: "stale-iv" },
          [stampDraftKey(ACCT_A, "epic-1:chat-1:block-1")]: {
            draftId: "fresh-iv",
          },
        },
      }),
      claimOp(INTERVIEW_DRAFTS_KEY, ACCT_A),
    );
    expect(interviewNext?.state).toEqual({
      ownerlessClaim: ACCT_A,
      drafts: {
        [stampDraftKey(ACCT_A, "epic-1:chat-1:block-1")]: {
          draftId: "fresh-iv",
        },
      },
    });
  });

  it("blocks an unstamped draft or canvas entry from resurrecting when a stamped lease exists at that address", () => {
    const composerNext = applyDraftEntryOperation(
      asRecord({
        drafts: {
          "epic-1:chat-1": { draftId: "zombie-draft" },
        },
        canvasByWindow: {
          w1: {
            "epic-1:chat-1": { annotations: ["zombie-ann"] },
          },
        },
        draftSlotsByAddress: {
          [stampDraftKey(ACCT_A, "epic-1:chat-1")]: {
            draftId: "sent-draft",
            used: true,
          },
        },
      }),
      claimOp(COMPOSER_DRAFTS_KEY, ACCT_A),
    );
    expect(composerNext?.state).toEqual({
      ownerlessClaim: ACCT_A,
      drafts: {},
      canvasByWindow: { w1: {} },
      draftSlotsByAddress: {
        [stampDraftKey(ACCT_A, "epic-1:chat-1")]: {
          draftId: "sent-draft",
          used: true,
        },
      },
    });

    const newChatNext = applyDraftEntryOperation(
      asRecord({
        draftPatchesByEpicId: {
          "epic-1": { draftId: "zombie-nc" },
        },
        draftSlotsByAddress: {
          [stampDraftKey(ACCT_A, "epic-1")]: {
            draftId: "sent-nc",
            used: true,
          },
        },
      }),
      claimOp(NEW_CONVERSATION_DRAFTS_KEY, ACCT_A),
    );
    expect(newChatNext?.state).toEqual({
      ownerlessClaim: ACCT_A,
      draftPatchesByEpicId: {},
      draftSlotsByAddress: {
        [stampDraftKey(ACCT_A, "epic-1")]: {
          draftId: "sent-nc",
          used: true,
        },
      },
    });
  });

  it("refuses a second owner when ownerlessClaim already names another owner and is idempotent for the claimant", () => {
    const claimed = asRecord({
      ownerlessClaim: ACCT_A,
      drafts: {
        "epic-1:chat-2": { draftId: "late-u" },
        [stampDraftKey(ACCT_A, "epic-1:chat-1")]: { draftId: "a-1" },
      },
    });

    expect(
      applyDraftEntryOperation(claimed, claimOp(COMPOSER_DRAFTS_KEY, ACCT_B)),
    ).toBeNull();

    const cleanClaimed = asRecord({
      ownerlessClaim: ACCT_A,
      drafts: {
        [stampDraftKey(ACCT_A, "epic-1:chat-1")]: { draftId: "a-1" },
      },
    });
    expect(
      applyDraftEntryOperation(
        cleanClaimed,
        claimOp(COMPOSER_DRAFTS_KEY, ACCT_A),
      ),
    ).toBeNull();
  });

  it("establishes ownerlessClaim on an empty or null composer record and no-ops on repeat", () => {
    const fromNull = applyDraftEntryOperation(
      null,
      claimOp(COMPOSER_DRAFTS_KEY, ACCT_A),
    );
    expect(fromNull).not.toBeNull();
    expect(stateOwnerlessClaim(fromNull?.state)).toBe(ACCT_A);
    expect(fromNull?.state).toEqual({ ownerlessClaim: ACCT_A });

    const fromEmpty = applyDraftEntryOperation(
      asRecord({}),
      claimOp(COMPOSER_DRAFTS_KEY, ACCT_A),
    );
    expect(fromEmpty?.state).toEqual({ ownerlessClaim: ACCT_A });

    expect(
      applyDraftEntryOperation(fromNull, claimOp(COMPOSER_DRAFTS_KEY, ACCT_A)),
    ).toBeNull();
  });
});
