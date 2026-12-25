import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import { artifactSubscribeV19 } from "@traycer/protocol/host/epic/artifact-subscribe";

/** The minor from which a server may answer that it could not read. */
const UNREAD_RECORDS_MINOR = 10;

type FrameSchema = (typeof artifactSubscribeV19)["serverFrameSchema"];

/** The server frames of one minor, or `null` where the line has no such minor. */
function serverFramesAt(minor: number): FrameSchema | null {
  const versions: Readonly<
    Partial<Record<number, { readonly contract: object }>>
  > = hostStreamRpcRegistry["artifact.subscribe"][1].versions;
  const contract = versions[minor]?.contract;
  if (contract === undefined || !("serverFrameSchema" in contract)) return null;
  const schema = contract.serverFrameSchema;
  return isFrameSchema(schema) ? schema : null;
}

function isFrameSchema(value: unknown): value is FrameSchema {
  return (
    typeof value === "object" &&
    value !== null &&
    "safeParse" in value &&
    typeof value.safeParse === "function"
  );
}

function answer(records: readonly unknown[]) {
  return {
    kind: "sessionRecords",
    hasBinaryPayload: false,
    authorityEpoch: "epoch-1",
    artifactId: "a",
    docGuid: "served",
    requestId: "question-1",
    records,
  };
}

/** The entries a reader of `schema` is left with, `null` for one it cannot read. */
function recordsRead(
  schema: FrameSchema | null,
  records: readonly unknown[],
): unknown {
  if (schema === null) return "no such minor";
  const parsed = schema.safeParse(answer(records));
  if (!parsed.success) return "refused";
  return parsed.data.kind === "sessionRecords" ? parsed.data.records : "other";
}

const mayPass = { result: "unread", docGuid: "earlier", askAgain: true };
const standing = { result: "unread", docGuid: "earlier", askAgain: false };

describe("artifact.subscribe@1.10", () => {
  it("is the registry's latest line", () => {
    const line = hostStreamRpcRegistry["artifact.subscribe"][1];
    expect(line.latestMinor).toBe(UNREAD_RECORDS_MINOR);
  });

  it("reads an entry that says the records could not be read, and whether asking again may help", () => {
    const schema = serverFramesAt(UNREAD_RECORDS_MINOR);
    expect(recordsRead(schema, [mayPass])).toEqual([mayPass]);
    expect(recordsRead(schema, [standing])).toEqual([standing]);
  });

  it("does not read such an entry that leaves out whether asking again may help", () => {
    const schema = serverFramesAt(UNREAD_RECORDS_MINOR);
    expect(
      recordsRead(schema, [{ result: "unread", docGuid: "earlier" }]),
    ).toEqual([null]);
  });

  it("still reads the entries of the minors before it", () => {
    const schema = serverFramesAt(UNREAD_RECORDS_MINOR);
    const earlier = [
      { result: "none", docGuid: "one" },
      { result: "nothing", docGuid: "two" },
    ];
    expect(recordsRead(schema, [...earlier, mayPass])).toEqual([
      ...earlier,
      mayPass,
    ]);
  });
});

describe("artifact.subscribe@1.9, read by a window that does not know the entry", () => {
  it("leaves it unreadable and keeps the entries beside it", () => {
    const none = { result: "none", docGuid: "one" };
    expect(
      recordsRead(artifactSubscribeV19.serverFrameSchema, [mayPass, none]),
    ).toEqual([null, none]);
  });
});
