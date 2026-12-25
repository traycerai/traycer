import { describe, expect, it } from "vitest";
import {
  upgradeRequestToVersion,
  upgradeResponseToVersion,
} from "@traycer/protocol/framework/index";
import {
  chatRecordRowFixture,
  recordListStampFixture,
} from "@traycer/protocol/host/epic/__fixtures__/chat-record-rows";
import {
  CHAT_RECORD_PREFER_UNARCHIVED_LIST_MINOR,
  CHAT_RECORD_SELECT_LIST_MINOR,
  LIST_CHAT_RECORDS_PAGE_MAX_ROWS,
} from "@traycer/protocol/host/epic/chat-records";
import {
  epicListChatRecordsUpgradeV117ToV118,
  epicListChatRecordsV117,
  epicListChatRecordsV118,
} from "@traycer/protocol/host/epic/contracts";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";

// What the `epic.listChatRecords@1.18` wire accepts. Whether a reply arm
// matches the scope a client sent, whether a Host may choose it, and what a
// client does with it belong to their own layers, not to these schemas.

const registry = hostRpcRegistry["epic.listChatRecords"];
const line = registry[1];
const preferVersion = line.versions[CHAT_RECORD_PREFER_UNARCHIVED_LIST_MINOR];
const selectVersion = line.versions[CHAT_RECORD_SELECT_LIST_MINOR];
const belowSelectVersions = [
  line.versions[7],
  line.versions[8],
  line.versions[9],
  line.versions[10],
  line.versions[11],
  line.versions[12],
  line.versions[13],
  line.versions[14],
  line.versions[15],
  line.versions[16],
];

const preferRequestSchema = preferVersion.contract.requestSchema;
const preferResponseSchema = preferVersion.contract.responseSchema;
const selectRequestSchema = selectVersion.contract.requestSchema;
const selectResponseSchema = selectVersion.contract.responseSchema;

const V16 = { major: 1, minor: 16 } as const;
const V17 = { major: 1, minor: 17 } as const;
const V18 = { major: 1, minor: 18 } as const;

const whole = recordListStampFixture;
const wholeTag = { scope: "whole", cutAt: whole } as const;
const unarchivedTag = { scope: "unarchived", cutAt: whole } as const;

const row = {
  ...chatRecordRowFixture,
  publicId: null,
  ownerEpoch: null,
  parentKind: "none",
} as const;

const base = { epicId: "epic-1", hasDocReplica: true } as const;
const selectRequest = (select: unknown) => ({
  ...base,
  knownRevision: null,
  select,
});
const preferRequest = (knownRevision: unknown) =>
  selectRequest({ kind: "preferUnarchived", knownRevision });

const touch = {
  id: "chat-1",
  ownerUserId: "user-2",
  updatedAt: 1_753_000_300_000,
  revision: 8,
};
const wholeUnchanged = {
  kind: "unchanged" as const,
  listStamp: whole,
  touched: [touch],
  publicationRedirectRevision: null,
};
const unarchivedUnchanged = {
  kind: "unarchivedUnchanged" as const,
  listStamp: unarchivedTag,
  touched: [touch],
  publicationRedirectRevision: null,
};

interface Case {
  readonly name: string;
  readonly value: unknown;
}

describe("epic.listChatRecords@1.18 on the installed line", () => {
  it("installs the preference minor above the fixed select minor, on an optional method off the released floor", () => {
    expect(preferVersion.contract).toBe(epicListChatRecordsV118);
    expect(preferVersion.upgradeFromPreviousVersion).toBe(
      epicListChatRecordsUpgradeV117ToV118,
    );
    expect(preferVersion.upgradeFromPreviousVersion.from).toEqual(V17);
    expect(preferVersion.upgradeFromPreviousVersion.to).toEqual(V18);
    // The floor of every fixed select stays where it was.
    expect(CHAT_RECORD_SELECT_LIST_MINOR).toBe(17);
    expect(selectVersion.contract).toBe(epicListChatRecordsV117);
    expect(registry.degrade).toEqual({ kind: "unsupported" });
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain("epic.listChatRecords");
  });

  it("grows no reply at @1.18, so nothing is gated on it", () => {
    expect(selectVersion).toHaveProperty("responseGrowthProjectionGated", true);
    expect(preferVersion).not.toHaveProperty("responseGrowthProjectionGated");
  });
});

describe("the @1.18 preference request", () => {
  it.each<Case>([
    { name: "no held cut", value: null },
    { name: "an unarchived cut", value: unarchivedTag },
    { name: "a whole cut", value: wholeTag },
  ])("round-trips with $name", ({ value }) => {
    const request = preferRequest(value);
    expect(preferRequestSchema.parse(request)).toEqual(request);
  });

  it.each<Case>([
    { name: "a bare whole stamp", value: whole },
    { name: "a tag with no cut", value: { scope: "whole" } },
    { name: "a cut with no tag", value: { cutAt: whole } },
    { name: "an unknown scope", value: { scope: "archived", cutAt: whole } },
    { name: "an empty scope", value: { scope: "", cutAt: whole } },
    { name: "a whole tag over whole keys", value: { ...wholeTag, ...whole } },
    {
      name: "an unarchived tag over whole keys",
      value: { ...unarchivedTag, ...whole },
    },
    { name: "a tag with an extra key", value: { ...wholeTag, extra: 1 } },
    {
      name: "a cut with an extra key",
      value: { scope: "whole", cutAt: { ...whole, extra: 1 } },
    },
    {
      name: "a cut with no touch revision",
      value: {
        scope: "unarchived",
        cutAt: { epoch: whole.epoch, revision: whole.revision },
      },
    },
    { name: "a tagged cut", value: { scope: "whole", cutAt: unarchivedTag } },
  ])("refuses $name as the held cut", ({ value }) => {
    expect(preferRequestSchema.safeParse(preferRequest(value)).success).toBe(
      false,
    );
  });

  it("refuses a preference with no held-cut key", () => {
    expect(
      preferRequestSchema.safeParse(selectRequest({ kind: "preferUnarchived" }))
        .success,
    ).toBe(false);
  });

  it.each<Case>([
    {
      name: "an archive cursor",
      value: selectRequest({
        kind: "preferUnarchived",
        knownRevision: null,
        after: null,
      }),
    },
    {
      name: "a page limit",
      value: selectRequest({
        kind: "preferUnarchived",
        knownRevision: null,
        limit: 20,
      }),
    },
  ])("refuses a preference carrying $name", ({ value }) => {
    expect(preferRequestSchema.safeParse(value).success).toBe(false);
  });

  it.each<Case>([
    { name: "a whole stamp", value: whole },
    { name: "an unarchived-tagged stamp", value: unarchivedTag },
    { name: "a whole-tagged stamp", value: wholeTag },
  ])("refuses $name at the top level beside the preference", ({ value }) => {
    expect(
      preferRequestSchema.safeParse({
        ...preferRequest(null),
        knownRevision: value,
      }).success,
    ).toBe(false);
  });

  it("refuses a preference with no top-level knownRevision", () => {
    const { knownRevision: _omitted, ...withoutStamp } = preferRequest(null);
    expect(preferRequestSchema.safeParse(withoutStamp).success).toBe(false);
  });

  it("is refused by @1.17, which never reads it as a whole read", () => {
    for (const held of [null, unarchivedTag, wholeTag]) {
      expect(selectRequestSchema.safeParse(preferRequest(held)).success).toBe(
        false,
      );
    }
  });
});

describe("the requests @1.17 serves, at @1.18", () => {
  it.each<Case>([
    { name: "a whole read", value: { ...base, knownRevision: null } },
    {
      name: "a whole read holding its stamp",
      value: { ...base, knownRevision: whole },
    },
    {
      name: "the fixed unarchived select",
      value: selectRequest({ kind: "unarchived", knownRevision: null }),
    },
    {
      name: "the fixed unarchived select holding its stamp",
      value: selectRequest({
        kind: "unarchived",
        knownRevision: unarchivedTag,
      }),
    },
    {
      name: "an archived page",
      value: selectRequest({ kind: "archived", after: "cursor-1", limit: 20 }),
    },
    {
      name: "an ids read",
      value: selectRequest({ kind: "ids", ids: ["chat-1", "chat-2"] }),
    },
    {
      name: "a search",
      value: selectRequest({
        kind: "search",
        text: "proto",
        roles: ["bot", "thread"],
        archived: "exclude",
        after: null,
        limit: 20,
      }),
    },
  ])("parses $name to the value @1.17 gives it", ({ value }) => {
    expect(preferRequestSchema.parse(value)).toEqual(
      selectRequestSchema.parse(value),
    );
  });

  it.each<Case>([
    {
      name: "a whole stamp in the fixed unarchived select",
      value: selectRequest({ kind: "unarchived", knownRevision: whole }),
    },
    {
      name: "a whole-tagged stamp in the fixed unarchived select",
      value: selectRequest({ kind: "unarchived", knownRevision: wholeTag }),
    },
    {
      name: "both stamps' keys in the fixed unarchived select",
      value: selectRequest({
        kind: "unarchived",
        knownRevision: { ...unarchivedTag, ...whole },
      }),
    },
    {
      name: "a stamp beside a select",
      value: {
        ...selectRequest({ kind: "ids", ids: ["chat-1"] }),
        knownRevision: whole,
      },
    },
    {
      name: "a stamp carrying both stamps' keys on a whole read",
      value: { ...base, knownRevision: { ...whole, ...unarchivedTag } },
    },
    {
      name: "a repeated id",
      value: selectRequest({ kind: "ids", ids: ["chat-1", "chat-1"] }),
    },
    {
      name: "a page limit above the bound",
      value: selectRequest({
        kind: "archived",
        after: null,
        limit: LIST_CHAT_RECORDS_PAGE_MAX_ROWS + 1,
      }),
    },
  ])("refuses $name, as @1.17 does", ({ value }) => {
    expect(selectRequestSchema.safeParse(value).success).toBe(false);
    expect(preferRequestSchema.safeParse(value).success).toBe(false);
  });
});

describe("a peer below the preference minor", () => {
  it("receives the preference as a whole read with no stamp, through every minor under select", () => {
    for (const held of [null, unarchivedTag, wholeTag]) {
      for (const version of belowSelectVersions) {
        expect(
          version.contract.requestSchema.parse(preferRequest(held)),
        ).toEqual({ ...base, knownRevision: null });
      }
    }
  });

  it("carries a whole read and its answer forward from @1.16 to @1.18", () => {
    const request = { ...base, knownRevision: whole };

    const upgraded = upgradeRequestToVersion(registry, V16, V18, request);
    expect(upgraded).toEqual(request);
    expect(preferRequestSchema.parse(upgraded)).toEqual(request);
    expect(
      preferResponseSchema.parse(
        upgradeResponseToVersion(registry, V16, V18, wholeUnchanged),
      ),
    ).toEqual(wholeUnchanged);
  });

  it("carries the fixed unarchived select and its answer forward from @1.17 to @1.18", () => {
    const request = {
      ...base,
      knownRevision: null,
      select: { kind: "unarchived", knownRevision: unarchivedTag },
    } as const;

    const upgraded = upgradeRequestToVersion(registry, V17, V18, request);
    expect(upgraded).toEqual(request);
    expect(preferRequestSchema.parse(upgraded)).toEqual(request);
    expect(
      preferResponseSchema.parse(
        upgradeResponseToVersion(registry, V17, V18, unarchivedUnchanged),
      ),
    ).toEqual(unarchivedUnchanged);
  });
});

describe("the @1.18 replies", () => {
  it.each<Case>([
    {
      name: "a whole snapshot",
      value: {
        kind: "snapshot",
        listStamp: whole,
        chats: [row],
        publicationRedirectRevision: null,
      },
    },
    { name: "a whole unchanged", value: wholeUnchanged },
    {
      name: "an unarchived snapshot",
      value: {
        kind: "unarchivedSnapshot",
        listStamp: unarchivedTag,
        chats: [row],
        publicationRedirectRevision: null,
      },
    },
    { name: "an unarchived unchanged", value: unarchivedUnchanged },
  ])("answers $name exactly as @1.17 does", ({ value }) => {
    expect(preferResponseSchema.parse(value)).toEqual(value);
    expect(selectResponseSchema.parse(value)).toEqual(value);
  });

  it.each([
    {
      name: "a bare whole stamp",
      stamp: whole,
      returnedOnWholeArm: true,
      returnedOnUnarchivedArm: false,
    },
    {
      name: "an unarchived-tagged stamp",
      stamp: unarchivedTag,
      returnedOnWholeArm: false,
      returnedOnUnarchivedArm: true,
    },
    {
      name: "a whole-tagged stamp",
      stamp: wholeTag,
      returnedOnWholeArm: false,
      returnedOnUnarchivedArm: false,
    },
  ])(
    "returns $name on a whole arm: $returnedOnWholeArm, on an unarchived arm: $returnedOnUnarchivedArm",
    ({ stamp, returnedOnWholeArm, returnedOnUnarchivedArm }) => {
      const returned = (kind: string): boolean =>
        preferResponseSchema.safeParse({
          ...wholeUnchanged,
          kind,
          listStamp: stamp,
        }).success;
      expect(returned("unchanged")).toBe(returnedOnWholeArm);
      expect(returned("unarchivedUnchanged")).toBe(returnedOnUnarchivedArm);
    },
  );
});
