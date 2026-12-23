/**
 * The focus and the next key through the rest of the moves: a selection held
 * during the move, a move to the pool, two documents open, a pool rollout, a
 * move when no editor had the focus, and held keystrokes staged against a
 * rebuilt pool paragraph. The stubs and shared setup are in
 * `epic-session-focus-at-switch-test-support.ts`.
 */
import {
  BASE,
  closeFocusWorld,
  expectInTheEditor,
  open,
  openFocusWorld,
  typedAndAnswered,
} from "./epic-session-focus-at-switch-test-support";
import * as Y from "yjs";
import * as coverage from "@/stores/epics/open-epic/runtime/body-update-coverage";
import { OwedBodyWork } from "@/stores/epics/open-epic/runtime/worker/owed-body-work";
import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  occurrences,
  paragraphBodyDoc,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { openFocusRig } from "@/lib/registries/test-support/epic-session-focus-at-switch-rig";

beforeEach(openFocusWorld);
afterEach(closeFocusWorld);

describe("the document stays typeable while the window moves from the pool to the computer", () => {
  it("a selection held during the move is the text the next key replaces", async () => {
    const rig = await open([BASE], undefined);
    await rig.clickInto(0, 0);
    await rig.selectRange(0, "published ".length, BASE.length);
    await rig.servers.poolLeaves();
    await rig.servers.computerSeeds({
      paragraphs: ["above line", BASE],
      position: 72,
    });

    expectInTheEditor(rig);
    expect(rig.caret(), "words is still selected").toEqual({
      paragraph: 1,
      offset: "published ".length,
      selected: "words",
    });
    await rig.press("X");
    await rig.reaches(["above line", "published X"]);
  }, 20_000);

  it("the move from a computer to the pool keeps the focus and the next key", async () => {
    const rig = await open([BASE], undefined);
    await rig.servers.poolLeaves();
    await rig.servers.computerSeeds({ paragraphs: [BASE], position: 72 });
    await rig.clickInto(0, BASE.length);
    await rig.press(" vda");
    rig.servers.serversRecordWhatArrived("answered");
    await rig.servers.secondPoolSeeds([`${BASE} vda`], 74);

    expectInTheEditor(rig);
    await rig.press(" vdb");
    await rig.reaches([`${BASE} vda vdb`]);
  }, 20_000);

  it("with two documents open, the one the person was typing in keeps the keys", async () => {
    const companionBefore = ["a different document"];
    const companionAfter = ["a different document revised on the computer"];
    const rig = await open([BASE], companionBefore);
    expect(rig.companionText()).toEqual(companionBefore);
    await rig.clickInto(0, "published".length);
    await typedAndAnswered(rig, " vda");
    await rig.servers.computerSeeds({
      paragraphs: ["published vda words"],
      companionParagraphs: companionAfter,
      position: 72,
    });
    await waitFor(() => expect(rig.companionText()).toEqual(companionAfter));

    expectInTheEditor(rig);
    await rig.press(" vdb");
    await rig.reaches(["published vda vdb words"]);
    expect(rig.companionText()).toEqual(companionAfter);
  }, 20_000);
});

it("a pool rollout keeps the focus and caret for the first key after the new pool's document appears", async () => {
  const rig = await open([BASE], undefined);
  await rig.clickInto(0, "published".length);
  await rig.press(" vda");
  await rig.poolAnswersAll(72);
  expect(rig.servers.snapshot().pool).toEqual(["published vda words"]);

  await rig.servers.newPoolSeeds({
    paragraphs: ["published vda words"],
    position: 73,
    receipt: "pool-document",
  });

  expectInTheEditor(rig);
  expect(rig.caret()).toEqual({
    paragraph: 0,
    offset: "published vda".length,
    selected: "",
  });
  await rig.press(" vdb");
  await rig.reaches(["published vda vdb words"]);
}, 20_000);

describe("guards: a move takes the focus from nobody", () => {
  it("the focus in the chat input stays there, and the keys are typed there", async () => {
    const rig = await open([BASE], undefined);
    await rig.clickInto(0, BASE.length);
    await typedAndAnswered(rig, " vda");
    await rig.clickIntoChatInput();
    await rig.servers.computerSeeds({
      paragraphs: [`${BASE} vda`],
      position: 72,
    });

    expect(rig.focusOwner()).toBe("chat-input");
    await rig.press("hello");
    expect(rig.chatInputValue()).toBe("hello");
    await rig.reaches([`${BASE} vda`]);
  }, 20_000);

  it("no editor had the focus: none takes it", async () => {
    const rig = await open([BASE], undefined);
    await rig.servers.poolLeaves();
    await rig.servers.computerSeeds({
      paragraphs: ["above line", BASE],
      position: 72,
    });

    expect(rig.focusOwner()).toBe("elsewhere");
    await rig.reaches(["above line", BASE]);
  }, 20_000);

  it("the line with the caret was deleted by the other person: the caret goes near it and the key is kept once", async () => {
    const rig = await open(["first line", "second line"], undefined);
    await rig.clickInto(1, "second line".length);
    await typedAndAnswered(rig, " vda");
    await rig.servers.computerSeeds({
      paragraphs: ["first line"],
      position: 72,
    });

    expectInTheEditor(rig);
    await rig.press(" vdb");
    await waitFor(() => expect(rig.text().join("\n")).toContain("vdb"));
    expect(occurrences(rig.text(), "vdb"), "vdb is in the editor once").toBe(1);
    await rig.servers.drive();
    expect(occurrences(rig.servers.snapshot().computer, "vdb")).toBe(1);
    expect(rig.text().at(0)).toContain("first line");
  }, 20_000);
});

it("stages held keystrokes against a rebuilt pool paragraph in one forward pass", async () => {
  const count = 150;
  const paragraph = "abcdefghij".repeat(825);
  const rig = await openFocusRig({
    name: "held-typing-rebuilt-pool",
    paragraphs: [paragraph],
    minors: { computer: 6, pool: 6 },
    staysOnComputer: true,
    sourcePosition: 57,
  });
  await rig.clickInto(0, paragraph.length);
  await rig.typeKeys("A");
  const { servers } = rig;
  await servers.send();
  await servers.sameComputerAnswers();
  const saved = servers.saveSourceSeed(57);
  const independent = paragraphBodyDoc(
    servers.artifactId,
    [paragraph + "A"],
    28_439,
  );
  const seed = { ...saved, update: Y.encodeStateAsUpdate(independent) };
  independent.destroy();
  servers.sameComputerAway();
  for (let index = 0; index < count; index++) await rig.typeKeys("x");
  const expected = [paragraph + "A" + "x".repeat(count)];
  expect(rig.text()).toEqual(expected);
  const pool = await servers.openPoolFromComputer(seed);
  const scalar = vi.spyOn(OwedBodyWork.prototype, "place");
  const proofs = vi.spyOn(coverage, "snapshotContainsBodyProof");
  try {
    await pool.deliverSeed();
    await waitFor(async () => {
      await servers.send();
      expect(pool.writes()).toBe(1);
    });
    expect(scalar.mock.calls.length).toBeLessThanOrEqual(1);
    expect(proofs.mock.calls.length).toBeLessThan(4 * count);
  } finally {
    proofs.mockRestore();
    scalar.mockRestore();
  }
  await pool.acknowledgeWrites();
  await waitFor(async () => {
    await servers.send();
    expect(servers.snapshot().unsynced).toBe(false);
  });
  expect(rig.text()).toEqual(expected);
  expect(pool.saved()).toEqual(expected);
  expect(servers.snapshot().retained).toBe(0);
}, 30_000);
