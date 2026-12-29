import { describe, expect, it } from "vitest";
import {
  EPIC_STATUS_ARTIFACT_PAIR_MINOR,
  EPIC_STATUS_CONVERSION_LOSS_MINOR,
  EPIC_STATUS_LESSON_MINOR,
  epicStatusFrameForNegotiatedMinor,
  epicStatusSubscribeServerFrameSchemaV10,
  epicStatusSubscribeServerFrameSchemaV13,
  epicStatusSubscribeServerFrameSchemaV14,
  epicStatusSubscribeServerFrameSchemaV15,
  epicStatusSubscribeServerFrameSchemaV16,
  epicStatusSubscribeServerFrameSchemaV17,
  epicStatusSubscribeV17,
  EPIC_STATUS_ARTIFACT_READ_PAIR_MINOR,
  epicStatusSubscribeV16,
} from "../status-subscribe";
import { hostStreamRpcRegistry } from "../../registry";
import { STATUS_SNAPSHOT_V13 } from "./epic-status-snapshot-fixture";

const LESSONS = [
  { state: "expected" },
  { state: "pending" },
  { state: "due", migratedAt: 42, hideForOtherTasks: "off" },
] as const;
const HIDDEN_LESSONS = [
  { state: "hidden", lesson: { state: "expected" } },
  { state: "hidden", lesson: { state: "pending" } },
  { state: "hidden", lesson: { state: "due", migratedAt: 42 } },
] as const;

const snapshot = {
  ...STATUS_SNAPSHOT_V13,
  artifactPair: "state1",
  conversionLoss: { items: [], more: 0 },
};
const sync = {
  kind: "cloudSyncStatus",
  authorityEpoch: "epoch-1",
  status: "connected",
  conversionLoss: { items: [], more: 0 },
  hasBinaryPayload: false,
};

describe("epic.status.subscribe@1.6 lesson", () => {
  it("registers epicStatusSubscribeV16 at the 1.6 slot", () => {
    const major = hostStreamRpcRegistry["epic.status.subscribe"][1];
    expect(major.versions[EPIC_STATUS_LESSON_MINOR]?.contract).toBe(
      epicStatusSubscribeV16,
    );
  });

  it.each(LESSONS)(
    "keeps $state and its fields on both frame kinds",
    (lesson) => {
      for (const frame of [
        { ...snapshot, lesson },
        { ...sync, lesson },
      ]) {
        expect(
          epicStatusSubscribeServerFrameSchemaV16.parse(frame),
        ).toMatchObject({ lesson });
      }
    },
  );

  it.each(HIDDEN_LESSONS)(
    "keeps hidden $lesson.state and its fields on both frame kinds",
    (lesson) => {
      for (const frame of [
        { ...snapshot, lesson },
        { ...sync, lesson },
      ]) {
        expect(
          epicStatusSubscribeServerFrameSchemaV16.parse(frame),
        ).toMatchObject({ lesson });
      }
    },
  );

  it.each([
    ["unknown state", { state: "later" }],
    ["hidden without a word", { state: "hidden" }],
    [
      "hidden with an unknown word",
      { state: "hidden", lesson: { state: "later" } },
    ],
    [
      "hidden due without its date",
      { state: "hidden", lesson: { state: "due" } },
    ],
    [
      "hidden in hidden",
      {
        state: "hidden",
        lesson: { state: "hidden", lesson: { state: "pending" } },
      },
    ],
    ["due without its date", { state: "due", hideForOtherTasks: "off" }],
    [
      "due with a saved on tick",
      { state: "due", migratedAt: 42, hideForOtherTasks: "on" },
    ],
  ])("reads %s as absent and preserves the frame", (_label, lesson) => {
    for (const frame of [
      { ...snapshot, lesson },
      { ...sync, lesson },
    ]) {
      const parsed = epicStatusSubscribeServerFrameSchemaV16.parse(frame);
      expect(parsed).toEqual({ ...frame, lesson: undefined });
    }
  });

  it.each([
    {
      minor: EPIC_STATUS_CONVERSION_LOSS_MINOR,
      schema: epicStatusSubscribeServerFrameSchemaV15,
      lesson: false,
      conversionLoss: true,
    },
    {
      minor: EPIC_STATUS_ARTIFACT_PAIR_MINOR,
      schema: epicStatusSubscribeServerFrameSchemaV14,
      lesson: false,
      conversionLoss: false,
    },
    {
      minor: 3,
      schema: epicStatusSubscribeServerFrameSchemaV13,
      lesson: false,
      conversionLoss: false,
    },
    {
      minor: 0,
      schema: epicStatusSubscribeServerFrameSchemaV10,
      lesson: false,
      conversionLoss: false,
    },
    {
      minor: EPIC_STATUS_LESSON_MINOR,
      schema: epicStatusSubscribeServerFrameSchemaV16,
      lesson: true,
      conversionLoss: true,
    },
  ])(
    "projects both frame kinds for peer minor $minor",
    ({ minor, schema, lesson, conversionLoss }) => {
      for (const frame of [
        epicStatusSubscribeServerFrameSchemaV16.parse({
          ...snapshot,
          lesson: HIDDEN_LESSONS[2],
        }),
        epicStatusSubscribeServerFrameSchemaV16.parse({
          ...sync,
          lesson: HIDDEN_LESSONS[2],
        }),
      ]) {
        const projected = epicStatusFrameForNegotiatedMinor(frame, minor);
        const projectedFrame = projected ?? {};
        expect(Object.hasOwn(projectedFrame, "lesson")).toBe(lesson);
        expect(Object.hasOwn(projectedFrame, "conversionLoss")).toBe(
          conversionLoss,
        );
        expect(schema.safeParse(projectedFrame).success).toBe(true);
      }
    },
  );

  it("leaves 1.6 frames unchanged", () => {
    for (const frame of [
      epicStatusSubscribeServerFrameSchemaV16.parse({
        ...snapshot,
        lesson: LESSONS[2],
      }),
      epicStatusSubscribeServerFrameSchemaV16.parse({
        ...sync,
        lesson: LESSONS[2],
      }),
    ]) {
      expect(
        epicStatusFrameForNegotiatedMinor(frame, EPIC_STATUS_LESSON_MINOR),
      ).toEqual(frame);
    }
  });

  it("keeps the live-task artifactPair refinement", () => {
    expect(
      epicStatusSubscribeServerFrameSchemaV16.safeParse({
        ...snapshot,
        artifactPair: "none",
      }).success,
    ).toBe(false);
  });
});

describe("epic.status.subscribe@1.7 artifact read pair", () => {
  it("adds the read pair to selection without changing the released status frames", () => {
    const { latestMinor, versions } =
      hostStreamRpcRegistry["epic.status.subscribe"][1];
    expect(latestMinor).toBe(EPIC_STATUS_ARTIFACT_READ_PAIR_MINOR);
    expect(versions[EPIC_STATUS_ARTIFACT_READ_PAIR_MINOR].contract).toBe(
      epicStatusSubscribeV17,
    );
    const selected = {
      kind: "artifactPairSelected",
      authorityEpoch: snapshot.authorityEpoch,
      artifactPair: "state2Read1",
      hasBinaryPayload: false,
    };
    for (const frame of [
      { ...snapshot, artifactPair: "state2Read1" },
      selected,
    ]) {
      expect(
        epicStatusSubscribeServerFrameSchemaV17.parse(frame),
      ).toMatchObject({
        artifactPair: "state2Read1",
      });
      expect(
        epicStatusSubscribeServerFrameSchemaV16.safeParse(frame).success,
      ).toBe(false);
      expect(
        epicStatusSubscribeServerFrameSchemaV16.parse({
          ...frame,
          artifactPair: "state2Index1",
        }),
      ).toMatchObject({ artifactPair: "state2Index1" });
    }
  });
});
