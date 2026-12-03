/**
 * Where no position decides, the new server's copy holds when every change of
 * mine that the old server confirmed is in it at its own place, with no change
 * of somebody else's directly beside mine: a fixed block, one that reads the
 * same in the copy as in the confirmed text, stands between my change and
 * theirs. Where both sides state a position, the position decides alone.
 *
 * A document in its room states no position, so these cases have none unless
 * they say so, and no receipt. "Holds" is: the window shows the computer's
 * copy, reads synced, and the computer is sent nothing. "Behind" is: the
 * window still shows the pool's copy and the computer is sent nothing.
 */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  bodyDoc,
  listBodyDoc,
  listItemElement,
  paragraphElement,
  COMPUTER_HOST_ID,
  openProofScenario,
  removeParagraph,
  replaceWordIn,
  setBoldIn,
  textOf,
  typeAtEndOf,
  useProofWorld,
  type ProofHost,
  type ProofScenario,
  type ProofServer,
} from "@/lib/registries/test-support/successor-body-rig";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
}));

const THREE = ["alpha", "beta", "gamma"] as const;
const FIVE = ["alpha", "beta", "gamma", "delta", "omega"] as const;
const ROOM: readonly ProofHost[] = [
  { hostId: POOL_HOST_ID, minor: 1 },
  { hostId: COMPUTER_HOST_ID, minor: 1 },
];

let ordinal = 0;
function open(
  label: string,
  paragraphs: readonly string[] | ((artifactId: string) => Y.Doc),
  hosts: readonly ProofHost[],
  seedPosition: number | undefined,
): Promise<ProofScenario> {
  ordinal += 1;
  return openProofScenario({
    name: `${label}-${String(ordinal)}`,
    hosts,
    seed: paragraphs,
    seedPosition,
    openedByApp: new Map(),
  });
}

let clientId = 8000;
function copyOf(scenario: ProofScenario, paragraphs: readonly string[]): Y.Doc {
  clientId += 1;
  return bodyDoc(scenario.artifactId, paragraphs, clientId);
}

describe("the successor holds when every confirmed change of mine is in it", () => {
  useProofWorld();

  /** The person changes the window's body and the pool takes and answers it. */
  async function change(
    scenario: ProofScenario,
    edit: (fragment: Y.XmlFragment) => void,
    expected: readonly string[],
  ): Promise<void> {
    const before = scenario.first.received().length;
    scenario.editBody(edit);
    await scenario.settle();
    expect(scenario.first.received()).toHaveLength(before + 1);
    expect(textOf(scenario.first.doc, scenario.artifactId)).toEqual(expected);
  }

  /** Another person's change reaches the window on the pool. */
  async function otherPerson(
    scenario: ProofScenario,
    edit: (fragment: Y.XmlFragment) => void,
  ): Promise<void> {
    scenario.first.refresh(edit, {});
    await scenario.settle();
  }

  async function expectHolds(
    scenario: ProofScenario,
    next: ProofServer,
  ): Promise<void> {
    await scenario.settle();
    expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
    expect(scenario.shown()).toEqual(textOf(next.doc, scenario.artifactId));
    expect(scenario.unsynced()).toBe(false);
    expect(next.received()).toHaveLength(0);
  }

  async function expectBehind(
    scenario: ProofScenario,
    next: ProofServer,
  ): Promise<void> {
    await scenario.settle();
    expect(scenario.shownBy()).toBe(POOL_HOST_ID);
    expect(scenario.shown()).toEqual(
      textOf(scenario.first.doc, scenario.artifactId),
    );
    expect(next.received()).toHaveLength(0);
  }

  const BETA_VM = ["alpha", "beta vm", "gamma", "delta", "omega"] as const;
  const typeInBeta = (scenario: ProofScenario) =>
    change(scenario, (f) => typeAtEndOf(f, 1, "vm"), BETA_VM);

  it("my word in the second paragraph is in the copy, and somebody else's words are in the last, with fixed blocks between: holds", async () => {
    const scenario = await open("para-holds", FIVE, ROOM, undefined);
    await typeInBeta(scenario);
    const next = await scenario.moveToNext({
      seed: copyOf(scenario, [
        "alpha",
        "beta vm",
        "gamma",
        "delta",
        "omega vx",
      ]),
      seedPosition: undefined,
    });

    await expectHolds(scenario, next);
  });

  describe("somebody else's words stand directly beside my word", () => {
    it.each([
      {
        name: "in the paragraph before: behind",
        copy: ["alpha vx", "beta vm", "gamma", "delta", "omega vy"],
      },
      {
        name: "in the paragraph after: behind",
        copy: ["alpha", "beta vm", "gamma vx", "delta", "omega vy"],
      },
    ])("$name", async ({ copy }) => {
      const scenario = await open("para-beside", FIVE, ROOM, undefined);
      await typeInBeta(scenario);
      const next = await scenario.moveToNext({
        seed: copyOf(scenario, copy),
        seedPosition: undefined,
      });

      await expectBehind(scenario, next);
    });
  });

  it("a copy with somebody else's words and not yet mine is behind, however long they go on, and holds when mine arrives", async () => {
    const scenario = await open("para-arrives", FIVE, ROOM, undefined);
    await typeInBeta(scenario);
    const next = await scenario.moveToNext({
      seed: copyOf(scenario, ["alpha", "beta", "gamma", "delta", "omega vx"]),
      seedPosition: undefined,
    });
    await expectBehind(scenario, next);

    next.refresh((f) => typeAtEndOf(f, 4, "vy"), {});
    await expectBehind(scenario, next);

    next.refresh((f) => typeAtEndOf(f, 1, "vm"), {});
    await expectHolds(scenario, next);
  });

  it("somebody else changing the same paragraph is behind, until it reads as confirmed, though a paragraph far away differs", async () => {
    const scenario = await open("para-same", FIVE, ROOM, undefined);
    await typeInBeta(scenario);
    const next = await scenario.moveToNext({
      seed: copyOf(scenario, [
        "alpha",
        "beta vx",
        "gamma",
        "delta",
        "omega vz",
      ]),
      seedPosition: undefined,
    });
    await expectBehind(scenario, next);

    next.refresh((f) => replaceWordIn(f, 1, "vx", "vm"), {});
    await expectHolds(scenario, next);
  });

  describe("another person's words in a paragraph I did not touch, missing from the copy", () => {
    it.each([
      {
        name: "far from mine, with fixed blocks between: do not matter",
        place: 4,
        copy: ["alpha", "beta vm", "gamma", "delta", "omega"],
        holds: true,
      },
      {
        name: "directly beside mine: behind",
        place: 2,
        copy: ["alpha", "beta vm", "gamma", "delta", "omega"],
        holds: false,
      },
    ])("$name", async ({ place, copy, holds }) => {
      const scenario = await open("para-untouched", FIVE, ROOM, undefined);
      await otherPerson(scenario, (f) => typeAtEndOf(f, place, "vo"));
      await change(scenario, (f) => typeAtEndOf(f, 1, "vm"), [
        "alpha",
        "beta vm",
        ...FIVE.slice(2).map((text, at) =>
          at + 2 === place ? `${text} vo` : text,
        ),
      ]);
      const next = await scenario.moveToNext({
        seed: copyOf(scenario, copy),
        seedPosition: undefined,
      });

      if (holds) await expectHolds(scenario, next);
      else await expectBehind(scenario, next);
    });
  });

  it("another person wrote in my paragraph after my word: a copy with only mine is behind, one with both holds", async () => {
    const scenario = await open("para-theirs-in-mine", FIVE, ROOM, undefined);
    await typeInBeta(scenario);
    await otherPerson(scenario, (f) => typeAtEndOf(f, 1, "vo"));
    const next = await scenario.moveToNext({
      seed: copyOf(scenario, [
        "alpha",
        "beta vm",
        "gamma",
        "delta",
        "omega vx",
      ]),
      seedPosition: undefined,
    });
    await expectBehind(scenario, next);

    next.refresh((f) => typeAtEndOf(f, 1, "vo"), {});
    await expectHolds(scenario, next);
  });

  it("two words of mine in one paragraph, with another person's change far away between them: both in the copy, theirs not", async () => {
    const scenario = await open("para-two-words", FIVE, ROOM, undefined);
    await change(scenario, (f) => typeAtEndOf(f, 1, "vm1"), [
      "alpha",
      "beta vm1",
      "gamma",
      "delta",
      "omega",
    ]);
    await otherPerson(scenario, (f) => typeAtEndOf(f, 4, "vo"));
    await change(scenario, (f) => typeAtEndOf(f, 1, "vm2"), [
      "alpha",
      "beta vm1 vm2",
      "gamma",
      "delta",
      "omega vo",
    ]);
    const next = await scenario.moveToNext({
      seed: copyOf(scenario, [
        "alpha",
        "beta vm1 vm2",
        "gamma",
        "delta",
        "omega",
      ]),
      seedPosition: undefined,
    });

    await expectHolds(scenario, next);
  });

  describe("a paragraph I deleted", () => {
    it.each([
      {
        name: "is gone from the copy, with another paragraph changed further away: holds",
        copy: ["alpha", "gamma", "delta", "omega vz"],
        holds: true,
      },
      {
        name: "is gone from the copy, with the paragraph beside it changed: behind",
        copy: ["alpha", "gamma vz", "delta", "omega"],
        holds: false,
      },
      {
        name: "is still there: behind",
        copy: ["alpha", "beta", "gamma", "delta", "omega vz"],
        holds: false,
      },
      {
        name: "is still there with somebody else's word in it: behind",
        copy: ["alpha", "beta vx", "gamma", "delta", "omega"],
        holds: false,
      },
      {
        name: "stands past its neighbour with words added: behind",
        copy: ["alpha", "gamma", "beta more", "delta", "omega vz"],
        holds: false,
      },
    ])("$name", async ({ copy, holds }) => {
      const scenario = await open("para-deleted", FIVE, ROOM, undefined);
      await change(scenario, (f) => removeParagraph(f, 1), [
        "alpha",
        "gamma",
        "delta",
        "omega",
      ]);
      const next = await scenario.moveToNext({
        seed: copyOf(scenario, copy),
        seedPosition: undefined,
      });

      if (holds) await expectHolds(scenario, next);
      else await expectBehind(scenario, next);
    });
  });

  describe("a paragraph I typed key by key and deleted again, all confirmed on the pool", () => {
    /** One letter at the end of a paragraph, one key. */
    const letter = (index: number, key: string) => (f: Y.XmlFragment) => {
      const paragraph = f.get(index);
      if (!(paragraph instanceof Y.XmlElement))
        throw new Error("expected a paragraph");
      const run = paragraph.get(0);
      if (!(run instanceof Y.XmlText)) throw new Error("expected text");
      run.insert(run.length, key);
    };

    it("the window stays on the pool while the new copy still shows that paragraph, and moves when it is gone", async () => {
      const scenario = await open("para-typed-gone", FIVE, ROOM, undefined);
      const keys: ((f: Y.XmlFragment) => void)[] = [
        (f) => f.insert(2, [paragraphElement("")]),
        ...[..."hello"].map((key) => letter(2, key)),
        (f) => removeParagraph(f, 2),
      ];
      for (const key of keys) {
        scenario.editBody(key);
        await scenario.settle();
      }
      expect(textOf(scenario.first.doc, scenario.artifactId)).toEqual([
        ...FIVE,
      ]);
      await otherPerson(scenario, (f) => typeAtEndOf(f, 4, "vo"));
      const next = await scenario.moveToNext({
        seed: copyOf(scenario, [
          "alpha",
          "beta",
          "gamma",
          "delta",
          "hello later",
          "omega vo vy",
        ]),
        seedPosition: undefined,
      });
      await expectBehind(scenario, next);

      next.refresh((f) => removeParagraph(f, 4), {});
      await expectHolds(scenario, next);
    });
  });

  describe("paragraphs are told apart by what they are, not by what they read", () => {
    it.each([
      {
        name: "two equal paragraphs, I changed the second, and the copy changed the first the same way: behind",
        copy: ["same vm", "same", "tail", "end vx"],
        holds: false,
      },
      {
        name: "two equal paragraphs, I changed the second, and the copy has it: holds",
        copy: ["same", "same vm", "tail", "end vx"],
        holds: true,
      },
    ])("$name", async ({ copy, holds }) => {
      const scenario = await open(
        "para-equal",
        ["same", "same", "tail", "end"],
        ROOM,
        undefined,
      );
      await change(scenario, (f) => typeAtEndOf(f, 1, "vm"), [
        "same",
        "same vm",
        "tail",
        "end",
      ]);
      const next = await scenario.moveToNext({
        seed: copyOf(scenario, copy),
        seedPosition: undefined,
      });

      if (holds) await expectHolds(scenario, next);
      else await expectBehind(scenario, next);
    });

    it("guard: the same characters with another mark in my paragraph: behind", async () => {
      const scenario = await open("para-marks", FIVE, ROOM, undefined);
      await typeInBeta(scenario);
      const marked = copyOf(scenario, [
        "alpha",
        "beta vm",
        "gamma",
        "delta",
        "omega",
      ]);
      setBoldIn(
        marked.getXmlFragment(
          // The body fragment of the scenario's document.
          scenario.fragmentName,
        ),
        1,
        4,
        true,
      );
      const next = await scenario.moveToNext({
        seed: marked,
        seedPosition: undefined,
      });

      await expectBehind(scenario, next);
    });

    it("guard: I changed the first and the last paragraph and the copy has only one of them: behind", async () => {
      const scenario = await open("para-one-of-two", FIVE, ROOM, undefined);
      await change(scenario, (f) => typeAtEndOf(f, 0, "va"), [
        "alpha va",
        "beta",
        "gamma",
        "delta",
        "omega",
      ]);
      await change(scenario, (f) => typeAtEndOf(f, 4, "vc"), [
        "alpha va",
        "beta",
        "gamma",
        "delta",
        "omega vc",
      ]);
      const next = await scenario.moveToNext({
        seed: copyOf(scenario, ["alpha va", "beta", "gamma", "delta", "omega"]),
        seedPosition: undefined,
      });

      await expectBehind(scenario, next);
    });
  });

  describe("a deletion next to a paragraph somebody else rewrote", () => {
    it.each([
      {
        name: "the copy lacks my deletion, where somebody else replaced the whole text of that paragraph and deleted the next: behind",
        copy: ["alpha", "epsilon", "delta", "omega"],
        holds: false,
      },
      {
        name: "the copy has my deletion and somebody else deleted the next paragraph: behind",
        copy: ["alpha", "delta", "omega"],
        holds: false,
      },
      {
        name: "the copy has my deletion and somebody else added words to the next paragraph: behind",
        copy: ["alpha", "gamma more", "delta", "omega"],
        holds: false,
      },
      {
        name: "the copy has my deletion and somebody else added words far away, with fixed blocks between: holds",
        copy: ["alpha", "gamma", "delta", "omega more"],
        holds: true,
      },
    ])("$name", async ({ copy, holds }) => {
      const scenario = await open("para-deleted-next", FIVE, ROOM, undefined);
      await change(scenario, (f) => removeParagraph(f, 1), [
        "alpha",
        "gamma",
        "delta",
        "omega",
      ]);
      const next = await scenario.moveToNext({
        seed: copyOf(scenario, copy),
        seedPosition: undefined,
      });

      if (holds) await expectHolds(scenario, next);
      else await expectBehind(scenario, next);
    });
  });

  describe("a list item that I split", () => {
    /** One item of two paragraphs, `alpha` and `beta`, then `mid` and `tail`. */
    const oneItem = (artifactId: string) =>
      listBodyDoc(artifactId, [["alpha", "beta"]], ["mid", "tail"], 8500);
    const split = (f: Y.XmlFragment) => {
      const list = f.get(0);
      if (!(list instanceof Y.XmlElement)) throw new Error("expected a list");
      const item = list.get(0);
      if (!(item instanceof Y.XmlElement)) throw new Error("expected an item");
      // One change: the paragraph leaves the item and an item takes it.
      const doc = f.doc;
      if (doc === null) throw new Error("expected the body in a document");
      doc.transact(() => {
        item.delete(1, 1);
        list.insert(1, [listItemElement(["beta"])]);
      });
    };

    it.each([
      {
        name: "the copy still has one item, and somebody else changed the tail: behind",
        items: [["alpha", "beta"]],
        changed: 2,
        holds: false,
      },
      {
        name: "the copy has two items and somebody else changed the paragraph beside the list: behind",
        items: [["alpha"], ["beta"]],
        changed: 1,
        holds: false,
      },
      {
        name: "the copy has two items and somebody else changed the tail, with a fixed block between: holds",
        items: [["alpha"], ["beta"]],
        changed: 2,
        holds: true,
      },
    ])("$name", async ({ items, changed, holds }) => {
      const scenario = await open("list-split", oneItem, ROOM, undefined);
      // No text changed: the pool confirms a change of structure.
      await change(scenario, split, ["alpha", "beta", "mid", "tail"]);
      clientId += 1;
      const copy = listBodyDoc(
        scenario.artifactId,
        items,
        ["mid", "tail"],
        clientId,
      );
      typeAtEndOf(copy.getXmlFragment(scenario.fragmentName), changed, "vx");
      const next = await scenario.moveToNext({
        seed: copy,
        seedPosition: undefined,
      });

      if (holds) await expectHolds(scenario, next);
      else await expectBehind(scenario, next);
    });
  });

  it("guard: a position still decides alone: confirmed at 12, the copy at 11 with my paragraph as confirmed is behind", async () => {
    const scenario = await open(
      "para-position",
      THREE,
      [
        { hostId: POOL_HOST_ID, minor: 5 },
        { hostId: COMPUTER_HOST_ID, minor: 5 },
      ],
      10,
    );
    scenario.first.answerPosition = 12;
    await change(scenario, (f) => typeAtEndOf(f, 1, "vm"), [
      "alpha",
      "beta vm",
      "gamma",
    ]);
    const next = await scenario.moveToNext({
      seed: copyOf(scenario, ["alpha vx", "beta vm", "gamma"]),
      seedPosition: 11,
    });

    await expectBehind(scenario, next);
  });
});
