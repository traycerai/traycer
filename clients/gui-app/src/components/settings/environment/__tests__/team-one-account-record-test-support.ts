/**
 * authn's stored rows and session record list for one account that several
 * `managed_profile` items name.
 */
import {
  teamProfileRecord,
  teamProfileRecordsBodyWithHistory,
} from "./team-configuration-test-support";

export const ENTRY_ID = "2f0c9a4e-6b1d-4c8a-9e57-3a1b7d2c4f10";
export const MEMBER_ID = "8b3e5d17-0a94-4f62-b1c8-6e9d2a7f5c31";
export const FOLDED_ID = "c41a7e92-5d38-4b06-a2f9-1e8c6b3d7a54";
const OWN_ITEM_RECORD_ID = "5a9d2c68-e1f7-4a3b-8c04-9b6e1f2d8a73";
const SAME_ACCOUNT_ID = "d7e14b3a-9c52-4e8f-b760-2a5c8d1e4f96";

/** A `managed_profile` row as authn stores it; a folded member names its entry. */
export function storedProfileRow(input: {
  readonly profileId: string;
  readonly name: string;
  readonly mergedInto: string | null;
  readonly revision: number;
}) {
  return {
    kind: "managed_profile",
    key: `claude:${input.profileId}`,
    value: {
      name: input.name,
      color: null,
      harnessId: "claude",
      accountIdentity: null,
      needsLink: false,
      enabled: true,
      bindingVersion: 2,
      custodyVersion: 4,
      spendScopeKey: {
        providerId: "claude",
        accountId: "shared-account",
        organizationId: null,
      },
      ...(input.mergedInto === null ? {} : { mergedInto: input.mergedInto }),
    },
    revision: input.revision,
  };
}

/** The session list for one account record and the ids aliased into it. */
export function oneAccountRecordList(input: {
  readonly profileId: string;
  readonly name: string;
  readonly otherNames: string[];
  readonly aliasedIds: readonly string[];
}) {
  return teamProfileRecordsBodyWithHistory(
    [
      {
        ...teamProfileRecord({
          profileId: input.profileId,
          harnessId: "claude",
          name: input.name,
          readerLabel: "live",
          kind: "oauth_code",
        }),
        otherNames: input.otherNames,
      },
    ],
    {
      removed: [],
      aliases: input.aliasedIds.map((oldProfileId) => ({
        harnessId: "claude",
        sourceScope: "environment",
        oldProfileId,
        profileId: input.profileId,
      })),
    },
  );
}

export const MEMBER_BEFORE_NAME_CHOICE = {
  record: "a folded member's record, before a name choice",
  items: [
    storedProfileRow({
      profileId: ENTRY_ID,
      name: "EntryName",
      mergedInto: null,
      revision: 1,
    }),
    storedProfileRow({
      profileId: MEMBER_ID,
      name: "MemberOwn",
      mergedInto: ENTRY_ID,
      revision: 1,
    }),
    storedProfileRow({
      profileId: FOLDED_ID,
      name: "FoldedName",
      mergedInto: null,
      revision: 1,
    }),
  ],
  list: oneAccountRecordList({
    profileId: MEMBER_ID,
    name: "EntryName",
    otherNames: ["FoldedName"],
    aliasedIds: [ENTRY_ID, FOLDED_ID],
  }),
  rowName: /^(EntryName|FoldedName|MemberOwn)/,
  listedName: "EntryName",
};

/**
 * One record each. `rowName` matches every name a row for it could carry;
 * `listedName` is the record's own name.
 */
export const ONE_ACCOUNT_SCENARIOS = [
  {
    record: "a record with its own item, before a name choice",
    items: [
      storedProfileRow({
        profileId: OWN_ITEM_RECORD_ID,
        name: "Work laptop",
        mergedInto: null,
        revision: 1,
      }),
      storedProfileRow({
        profileId: SAME_ACCOUNT_ID,
        name: "Home desktop",
        mergedInto: null,
        revision: 1,
      }),
    ],
    list: oneAccountRecordList({
      profileId: OWN_ITEM_RECORD_ID,
      name: "Work laptop",
      otherNames: ["Home desktop"],
      aliasedIds: [SAME_ACCOUNT_ID],
    }),
    rowName: /^(Work laptop|Home desktop)/,
    listedName: "Work laptop",
  },
  {
    record: "a record with its own item, after a name choice",
    items: [
      storedProfileRow({
        profileId: OWN_ITEM_RECORD_ID,
        name: "Chosen",
        mergedInto: null,
        revision: 2,
      }),
      storedProfileRow({
        profileId: SAME_ACCOUNT_ID,
        name: "Chosen",
        mergedInto: null,
        revision: 2,
      }),
    ],
    list: oneAccountRecordList({
      profileId: OWN_ITEM_RECORD_ID,
      name: "Chosen",
      otherNames: [],
      aliasedIds: [SAME_ACCOUNT_ID],
    }),
    rowName: /^Chosen/,
    listedName: "Chosen",
  },
  MEMBER_BEFORE_NAME_CHOICE,
  {
    record: "a folded member's record, after a name choice",
    items: [
      storedProfileRow({
        profileId: ENTRY_ID,
        name: "Chosen",
        mergedInto: null,
        revision: 2,
      }),
      storedProfileRow({
        profileId: MEMBER_ID,
        name: "MemberOwn",
        mergedInto: ENTRY_ID,
        revision: 1,
      }),
      storedProfileRow({
        profileId: FOLDED_ID,
        name: "Chosen",
        mergedInto: null,
        revision: 2,
      }),
    ],
    list: oneAccountRecordList({
      profileId: MEMBER_ID,
      name: "Chosen",
      otherNames: [],
      aliasedIds: [ENTRY_ID, FOLDED_ID],
    }),
    rowName: /^(Chosen|MemberOwn)/,
    listedName: "Chosen",
  },
];
