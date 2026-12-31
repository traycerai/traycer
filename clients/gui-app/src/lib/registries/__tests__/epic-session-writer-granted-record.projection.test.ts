/**
 * Where a handle reads its artifacts from its projection, a displayed writer
 * is judged against the record it was granted on: a kind change revokes it,
 * and no later frame restores it while the kind differs.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { openReleaseRig } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  closeReleaseWorld,
  line,
  openReleaseWorld,
} from "./epic-session-held-body-release-test-support";

beforeEach(openReleaseWorld);
afterEach(closeReleaseWorld);

describe("a displayed writer on a handle that reads its projection", () => {
  it("is revoked by a kind change, is not restored by a later frame while the kind differs, and is restored when the kind returns", async () => {
    const name = "projection-granted-kind";
    const epicId = `epic-${name}`;
    const rig = await openReleaseRig({
      name,
      paragraphs: line(),
      minors: { pool: 5, computer: 5 },
      staysOnComputer: false,
    });
    const handle = __getOpenEpicRegistryForTests().peek(epicId);
    if (handle === null) throw new Error("the task is not open");
    const { artifactId } = rig;
    const record = handle.store.getState().artifacts.byId[artifactId];
    expect(
      handle.store.getState().displayedWriterByArtifactId[artifactId],
    ).toBe("writable");
    const values: (string | undefined)[] = [];
    const stop = handle.store.subscribe((state) => {
      values.push(state.displayedWriterByArtifactId[artifactId]);
    });
    onTestFinished(stop);
    let revision = 1_000_000;
    const listed = (kind: "spec" | "ticket", title: string) => {
      revision += 1;
      handle.projection.apply(
        {
          artifacts: {
            byId: {
              ...handle.store.getState().artifacts.byId,
              [artifactId]: { ...record, kind, title },
            },
            allIds: handle.store.getState().artifacts.allIds,
          },
        },
        revision,
      );
    };
    const writer = () =>
      handle.store.getState().displayedWriterByArtifactId[artifactId];

    listed("ticket", "Doc");
    expect(writer()).toBe("lost");
    const lostAt = values.indexOf("lost");
    listed("ticket", "Doc, renamed");
    listed("ticket", "Doc, renamed again");

    expect(writer(), "no frame restores it while the kind differs").toBe(
      "lost",
    );
    expect(values.slice(lostAt)).not.toContain("writable");
    listed("spec", "Doc");
    expect(writer()).toBe("writable");
  });
});
