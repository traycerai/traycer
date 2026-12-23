/**
 * authn's stored rows and session record list for one account that several
 * `managed_profile` items name.
 */
import {
  teamProfileRecord,
  teamProfileRecordsBodyWithHistory,
  type TeamProfileRecordWireRow,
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
  readonly harnessId: string;
  readonly needsLink: boolean;
}) {
  return {
    kind: "managed_profile",
    key: `${input.harnessId}:${input.profileId}`,
    value: {
      name: input.name,
      color: null,
      harnessId: input.harnessId,
      accountIdentity: null,
      needsLink: input.needsLink,
      enabled: true,
      bindingVersion: 2,
      custodyVersion: 4,
      spendScopeKey: {
        providerId: input.harnessId,
        accountId: "shared-account",
        organizationId: null,
      },
      ...(input.mergedInto === null ? {} : { mergedInto: input.mergedInto }),
    },
    revision: input.revision,
  };
}

/** The host a computer's offered ids are scoped to, and a second computer. */
export const OFFERING_HOST_ID = "6f1c2a9e-4b7d-4e3a-9c58-2d1e7f3b8a40";
export const OTHER_HOST_ID = "a3d5e7f9-1b2c-4d6e-8f90-5a4b3c2d1e0f";

/** A distinct valid v4 UUID for each `n`. */
function fixtureId(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

function accountName(n: number): string {
  return `Account ${String(n).padStart(2, "0")}`;
}

function liveRecord(
  profileId: string,
  harnessId: string,
  name: string,
): TeamProfileRecordWireRow {
  return teamProfileRecord({
    profileId,
    harnessId,
    name,
    readerLabel: "live",
    kind: "oauth_code",
  });
}

function unfoldedRow(input: {
  readonly harnessId: string;
  readonly profileId: string;
  readonly name: string;
  readonly needsLink: boolean;
  readonly revision: number;
}) {
  return storedProfileRow({ ...input, mergedInto: null });
}

const ACCOUNT_NUMBERS = Array.from({ length: 16 }, (_, index) => index + 1);
/** Records whose offered old id still has an item of its own. */
const OLD_ITEM_ACCOUNT_NUMBERS: readonly number[] = [1, 5, 9, 14];
/** The 15 other offered ids, none with an item: three accounts have two. */
const ALIAS_ONLY_ACCOUNT_NUMBERS: readonly number[] = [
  ...ACCOUNT_NUMBERS.filter((n) => !OLD_ITEM_ACCOUNT_NUMBERS.includes(n)),
  2,
  3,
  4,
];
export const ACCOUNT_NAMES = ACCOUNT_NUMBERS.map(accountName);
export const ACCOUNT_01_ID = fixtureId(0x101);
/** The record item's revision; the offered old items have revision 2. */
export const RECORD_ITEM_REVISION = 5;
export const GROK_ID = fixtureId(0x401);
const GROK_OLD_ID = fixtureId(0x402);
export const UNLINKED_GROK_ID = fixtureId(0x403);

function offeredAlias(oldProfileId: string, accountNumber: number) {
  return {
    harnessId: "claude",
    sourceScope: OFFERING_HOST_ID,
    oldProfileId,
    profileId: fixtureId(0x100 + accountNumber),
  };
}

/**
 * A cloud-read Personal whose computer offered ids that authn aliased to
 * records with items of their own: each offered item precedes its record's.
 */
export const REAL_SHAPE = {
  items: [
    ...ACCOUNT_NUMBERS.flatMap((n) => {
      const own = unfoldedRow({
        harnessId: "claude",
        profileId: fixtureId(0x100 + n),
        name: accountName(n),
        needsLink: false,
        revision: RECORD_ITEM_REVISION,
      });
      if (!OLD_ITEM_ACCOUNT_NUMBERS.includes(n)) return [own];
      const offered = unfoldedRow({
        harnessId: "claude",
        profileId: fixtureId(0x200 + n),
        name: accountName(n),
        needsLink: true,
        revision: 2,
      });
      return [offered, own];
    }),
    unfoldedRow({
      harnessId: "grok",
      profileId: GROK_OLD_ID,
      name: "Grok old",
      needsLink: false,
      revision: 1,
    }),
    unfoldedRow({
      harnessId: "grok",
      profileId: GROK_ID,
      name: "Grok account",
      needsLink: false,
      revision: 1,
    }),
    unfoldedRow({
      harnessId: "grok",
      profileId: UNLINKED_GROK_ID,
      name: "Unlinked grok",
      needsLink: true,
      revision: 1,
    }),
  ],
  list: teamProfileRecordsBodyWithHistory(
    [
      ...ACCOUNT_NUMBERS.map((n) =>
        liveRecord(fixtureId(0x100 + n), "claude", accountName(n)),
      ),
      liveRecord(GROK_ID, "grok", "Grok account"),
    ],
    {
      removed: [],
      aliases: [
        ...OLD_ITEM_ACCOUNT_NUMBERS.map((n) =>
          offeredAlias(fixtureId(0x200 + n), n),
        ),
        ...ALIAS_ONLY_ACCOUNT_NUMBERS.map((n, index) =>
          offeredAlias(fixtureId(0x300 + index), n),
        ),
        {
          harnessId: "grok",
          sourceScope: "environment",
          oldProfileId: GROK_OLD_ID,
          profileId: GROK_ID,
        },
      ],
    },
  ),
};

const ACCOUNT_X_ID = fixtureId(0x501);
const ACCOUNT_Y_ID = fixtureId(0x502);
const SHARED_ID = fixtureId(0x503);

/** One offered id that two computers used for two accounts. */
export const AMBIGUOUS = {
  items: [
    unfoldedRow({
      harnessId: "claude",
      profileId: ACCOUNT_X_ID,
      name: "Account X",
      needsLink: false,
      revision: 1,
    }),
    unfoldedRow({
      harnessId: "claude",
      profileId: ACCOUNT_Y_ID,
      name: "Account Y",
      needsLink: false,
      revision: 1,
    }),
    unfoldedRow({
      harnessId: "claude",
      profileId: SHARED_ID,
      name: "Shared id",
      needsLink: true,
      revision: 1,
    }),
  ],
  list: teamProfileRecordsBodyWithHistory(
    [
      liveRecord(ACCOUNT_X_ID, "claude", "Account X"),
      liveRecord(ACCOUNT_Y_ID, "claude", "Account Y"),
    ],
    {
      removed: [],
      aliases: [
        {
          harnessId: "claude",
          sourceScope: OFFERING_HOST_ID,
          oldProfileId: SHARED_ID,
          profileId: ACCOUNT_X_ID,
        },
        {
          harnessId: "claude",
          sourceScope: OTHER_HOST_ID,
          oldProfileId: SHARED_ID,
          profileId: ACCOUNT_Y_ID,
        },
      ],
    },
  ),
};

function removedRecord(profileId: string) {
  return {
    profileId,
    harnessId: "claude",
    removedAt: 1_700_000_000,
    personIntentNumber: "1",
  };
}

const REMOVED_01_ID = fixtureId(0x601);
const KEPT_02_ID = fixtureId(0x602);
const REMOVED_03_ID = fixtureId(0x603);
const OLD_01_ID = fixtureId(0x604);

/**
 * After a person removed two accounts: one's offered old item is still stored,
 * and the other's own item outlived the Remove.
 */
export const REMOVED_FOLDED = {
  items: [
    unfoldedRow({
      harnessId: "claude",
      profileId: OLD_01_ID,
      name: "Account 01",
      needsLink: true,
      revision: 2,
    }),
    unfoldedRow({
      harnessId: "claude",
      profileId: KEPT_02_ID,
      name: "Account 02",
      needsLink: false,
      revision: 1,
    }),
    unfoldedRow({
      harnessId: "claude",
      profileId: REMOVED_03_ID,
      name: "Account 03",
      needsLink: false,
      revision: 1,
    }),
  ],
  list: teamProfileRecordsBodyWithHistory(
    [liveRecord(KEPT_02_ID, "claude", "Account 02")],
    {
      removed: [removedRecord(REMOVED_01_ID), removedRecord(REMOVED_03_ID)],
      aliases: [
        {
          harnessId: "claude",
          sourceScope: OFFERING_HOST_ID,
          oldProfileId: OLD_01_ID,
          profileId: REMOVED_01_ID,
        },
      ],
    },
  ),
};

const LIVE_L_ID = fixtureId(0x701);
const REMOVED_R1_ID = fixtureId(0x702);
const REMOVED_R2_ID = fixtureId(0x703);
const MIXED_ID = fixtureId(0x704);
const TWO_REMOVED_ID = fixtureId(0x705);

function claudeAlias(
  oldProfileId: string,
  profileId: string,
  sourceScope: string,
) {
  return { harnessId: "claude", sourceScope, oldProfileId, profileId };
}

/**
 * Offered ids that two computers used for two accounts: one for a live and a
 * removed record, one for two removed records.
 */
export const AMBIGUOUS_WITH_REMOVED = {
  items: [
    unfoldedRow({
      harnessId: "claude",
      profileId: LIVE_L_ID,
      name: "Account L",
      needsLink: false,
      revision: 1,
    }),
    unfoldedRow({
      harnessId: "claude",
      profileId: MIXED_ID,
      name: "Mixed id",
      needsLink: true,
      revision: 1,
    }),
    unfoldedRow({
      harnessId: "claude",
      profileId: TWO_REMOVED_ID,
      name: "Two removed",
      needsLink: true,
      revision: 1,
    }),
  ],
  list: teamProfileRecordsBodyWithHistory(
    [liveRecord(LIVE_L_ID, "claude", "Account L")],
    {
      removed: [removedRecord(REMOVED_R1_ID), removedRecord(REMOVED_R2_ID)],
      aliases: [
        claudeAlias(MIXED_ID, LIVE_L_ID, OFFERING_HOST_ID),
        claudeAlias(MIXED_ID, REMOVED_R1_ID, OTHER_HOST_ID),
        claudeAlias(TWO_REMOVED_ID, REMOVED_R1_ID, OFFERING_HOST_ID),
        claudeAlias(TWO_REMOVED_ID, REMOVED_R2_ID, OTHER_HOST_ID),
      ],
    },
  ),
};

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
      harnessId: "claude",
      needsLink: false,
    }),
    storedProfileRow({
      profileId: MEMBER_ID,
      name: "MemberOwn",
      mergedInto: ENTRY_ID,
      revision: 1,
      harnessId: "claude",
      needsLink: false,
    }),
    storedProfileRow({
      profileId: FOLDED_ID,
      name: "FoldedName",
      mergedInto: null,
      revision: 1,
      harnessId: "claude",
      needsLink: false,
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
        harnessId: "claude",
        needsLink: false,
      }),
      storedProfileRow({
        profileId: SAME_ACCOUNT_ID,
        name: "Home desktop",
        mergedInto: null,
        revision: 1,
        harnessId: "claude",
        needsLink: false,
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
        harnessId: "claude",
        needsLink: false,
      }),
      storedProfileRow({
        profileId: SAME_ACCOUNT_ID,
        name: "Chosen",
        mergedInto: null,
        revision: 2,
        harnessId: "claude",
        needsLink: false,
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
        harnessId: "claude",
        needsLink: false,
      }),
      storedProfileRow({
        profileId: MEMBER_ID,
        name: "MemberOwn",
        mergedInto: ENTRY_ID,
        revision: 1,
        harnessId: "claude",
        needsLink: false,
      }),
      storedProfileRow({
        profileId: FOLDED_ID,
        name: "Chosen",
        mergedInto: null,
        revision: 2,
        harnessId: "claude",
        needsLink: false,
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
