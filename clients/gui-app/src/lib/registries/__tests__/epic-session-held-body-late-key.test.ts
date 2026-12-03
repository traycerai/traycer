/**
 * A window takes the new copy without stopping its editor, so a key can land at
 * any moment of the move. It is then in more than one capture of the outgoing
 * body, and still belongs on the computer once, in its own line.
 *
 * A moment is a number of microtasks after the copy that proves the move was
 * handed to the worker. The numbers only spread the keys over the move: the
 * expected end is the same at each of them.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
  type BodyEdit,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";

const LINE = "published words vn2a vn2b";

const LATE_KEYS: readonly {
  readonly label: string;
  readonly edit: BodyEdit;
  readonly line: string;
}[] = [
  {
    label: "a word",
    edit: edits.append(0, "vn2d"),
    line: `${LINE} vn2c vn2d vn2e`,
  },
  {
    label: "a correction",
    edit: edits.replace(0, "vn2c", "vn2x"),
    line: `${LINE} vn2x vn2e`,
  },
  { label: "a deletion", edit: edits.remove(0, "vn2c"), line: `${LINE} vn2e` },
];
const MOMENTS = [30, 42, 45, 60, 80, 120];

let restoreWorld: (() => void) | null = null;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  restoreWorld?.();
  restoreWorld = null;
});

async function passMicrotasks(count: number): Promise<void> {
  for (let passed = 0; passed < count; passed += 1) await Promise.resolve();
}

it.each(
  LATE_KEYS.flatMap((late) => MOMENTS.map((moment) => ({ ...late, moment }))),
)(
  "$label and a next word, typed in the outgoing editor at $moment, land once",
  async ({ label, edit, line, moment }) => {
    const name = `late-key-${label.replaceAll(" ", "-")}-${String(moment)}`;
    const rig = await openReleaseRig({
      name,
      paragraphs: ["published words"],
      staysOnComputer: false,
      minors: { pool: 5, computer: 5 },
    });
    rig.otherWindowTypesOnPool("vn2a");
    await rig.type(edits.append(0, "vn2b"));
    await rig.poolAnswers(72, undefined);
    await rig.poolLeaves();
    await rig.computerSeeds({
      paragraphs: ["published words vn2a"],
      position: 71,
    });
    await rig.type(edits.append(0, "vn2c"));
    const outgoing = __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    )?.source;
    assertTestFixture(outgoing, "expected the pool's body to be held");
    const outgoingBody = outgoing.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(outgoingBody, "expected the outgoing editor's body");

    await rig.computerEdits(
      edits.after(0, "published words vn2a", "vn2b"),
      72,
      "frame-only",
    );
    const moved = rig.drive();
    await passMicrotasks(moment);
    expect(
      outgoing.mountedBodyIds?.(),
      "the outgoing editor is still bound",
    ).toContain(rig.artifactId);
    edit(outgoingBody);
    edits.append(0, "vn2e")(outgoingBody);
    await moved;

    await rig.reaches({ text: [line], order: "exact" });
    const end = rig.snapshot();
    expect(end.poolWrites, "the pool was sent b and nothing else").toBe(1);
    expect(
      end.suspensions.filter((call) => call.endsWith(":true")),
      "the editor was never stopped",
    ).toEqual([]);
  },
  20_000,
);
