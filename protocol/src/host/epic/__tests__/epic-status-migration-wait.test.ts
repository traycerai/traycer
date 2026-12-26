import { expect, it } from "vitest";
import {
  epicStatusFrameForNegotiatedMinor,
  epicStatusSubscribeServerFrameSchemaV12,
  epicStatusSubscribeServerFrameSchemaV13,
  epicStatusSubscribeServerFrameSchemaV15,
} from "../status-subscribe";
import { STATUS_SNAPSHOT_V13 } from "./epic-status-snapshot-fixture";

const prepare = { phase: "prepare", chunksDone: 0, chunksTotal: 1 } as const;
const progress = { ...prepare, waitingFor: "removal" } as const;
const frames = [
  {
    ...STATUS_SNAPSHOT_V13,
    artifactPair: null,
    migration: { state: "running", progress },
  },
  {
    kind: "migrationProgress",
    authorityEpoch: "epoch-1",
    hasBinaryPayload: false,
    ...progress,
  },
] as const;

it.each(frames)(
  "projects the removal wait per subscriber on $kind",
  (frame) => {
    const current = epicStatusSubscribeServerFrameSchemaV15.parse(frame);
    const field = frame.kind === "snapshot" ? "migration.progress" : "";
    for (const minor of [0, 1, 2, 3, 4, 5]) {
      const sent = epicStatusFrameForNegotiatedMinor(current, minor);
      const schema =
        minor < 3
          ? epicStatusSubscribeServerFrameSchemaV12
          : epicStatusSubscribeServerFrameSchemaV13;
      const parsed = schema.parse(sent);
      for (const value of [sent, parsed]) {
        if (field)
          expect(value).toHaveProperty(field, minor < 3 ? prepare : progress);
        else {
          expect(value).toMatchObject(prepare);
          if (minor < 3) expect(value).not.toHaveProperty("waitingFor");
          else expect(value).toMatchObject(progress);
        }
      }
    }
  },
);

it("ignores a future wait without losing the step", () => {
  const parsed = epicStatusSubscribeServerFrameSchemaV13.parse({
    ...frames[1],
    waitingFor: "future",
  });
  expect(parsed).toMatchObject(prepare);
  expect(parsed).not.toMatchObject({ waitingFor: "future" });
});
