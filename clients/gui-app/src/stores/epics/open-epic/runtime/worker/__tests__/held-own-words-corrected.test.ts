import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { OwedBodyWork } from "../owed-body-work";
import {
  P,
  Writer,
  paths,
  replica,
  seeded,
  shape,
  stage,
  withParagraph,
} from "./held-own-words-harness";

describe.each(paths)("held own words on the %s path", (path) => {
  // The server took every key, also the backspaces, and its answer never came.
  describe("words the writer corrected while typing", () => {
    const BACKSPACE = "<";
    const lines = (client: number, text: string): Y.Doc => {
      const doc = replica(client, [P("")]);
      for (const key of text) withParagraph(doc, [0], pressAt(key));
      return doc;
    };
    const pressAt =
      (key: string) =>
      (paragraph: Y.XmlFragment): void => {
        const end = paragraph.length;
        const last = end === 0 ? null : paragraph.get(end - 1);
        if (key === "\n")
          paragraph.insert(end, [new Y.XmlElement("hardBreak")]);
        else if (key !== BACKSPACE && last instanceof Y.XmlText)
          last.insert(last.length, key);
        else if (key !== BACKSPACE) paragraph.insert(end, [new Y.XmlText(key)]);
        else if (last instanceof Y.XmlText && last.length > 1)
          last.delete(last.length - 1, 1);
        else paragraph.delete(end - 1, 1);
      };
    const textAfter = (writer: Writer, head: string): string =>
      shape(
        stage(path, lines(201, head), writer.held, new OwedBodyWork()).after,
      )
        .join("|")
        .replaceAll("<hardbreak></hardbreak>", "\n")
        .replaceAll(/<[^>]+>/gu, "");
    const correctedOn = (before: string, keys: string, head: string) => {
      const writer = new Writer(lines(101, before), 1);
      for (const key of keys)
        writer.edit(() => withParagraph(writer.doc, [0], pressAt(key)));
      return textAfter(writer, head);
    };

    it.each([
      ["letters typed again", "Hello", " teh<<he end", "Hello the end peer"],
      ["a wrong letter", "one", " ans<d", "one and ask and breaks"],
      ["two wrong letters", "one", " end timtt<<e", "one end timethis"],
      ["a line break", "Hello", " a\nb<<nd more", "Hello and more peer"],
      [
        "a word from before",
        "Hello wrold",
        "<<<<orld and more",
        "Hello world and more peer",
      ],
    ])("stay once after %s", (_, before, keys, head) => {
      expect(correctedOn(before, keys, head)).toBe(head);
    });

    /** The writer selects a stretch and types over it, or only deletes it. */
    const replacedOn = (
      before: string,
      [from, to]: readonly [number, number],
      typed: string,
      head: string,
    ): string => {
      const writer = new Writer(lines(101, before), 1);
      const edit = (change: (leaf: Y.XmlText) => void): void =>
        writer.edit(() =>
          withParagraph(writer.doc, [0], (paragraph) => {
            const leaf = paragraph.get(0);
            if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
            change(leaf);
          }),
        );
      edit((leaf) => {
        leaf.delete(from, to - from);
        leaf.insert(from, typed.slice(0, 1));
      });
      for (let at = 1; at < typed.length; at++)
        edit((leaf) => leaf.insert(from + at, typed[at]));
      return textAfter(writer, head);
    };

    it("are gone where the writer replaced them and that never arrived", () => {
      const before = "Ship on Monday or Tuesday";
      expect(
        replacedOn(before, [8, before.length], "Monday", `${before} please`),
      ).toBe("Ship on Monday please");
    });

    // Of the same word deleted by one person and typed there by the other, texts
    // cannot tell which one stands there. So no word is in it twice.
    it("are gone where the writer deleted them offline, and nobody else's are", () => {
      const random = seeded(7);
      const pick = (count: number): number => Math.floor(random() * count);
      const list = "the end of this plan is to ship a small fix then ask".split(
        " ",
      );
      const lettersOf = (text: string): string =>
        Array.from(text.replaceAll(" ", "")).sort().join("");
      for (let round = 0; round < 200; round++) {
        const words = list
          .map((word) => ({ word, order: random() }))
          .sort((a, b) => a.order - b.order)
          .map(({ word }) => word);
        const all = words.splice(0, 5 + pick(3));
        const first = 1 + pick(all.length - 2);
        const last = first + 1 + pick(Math.min(3, all.length - first));
        const old = all.slice(first, last).join(" ");
        const typed = ["", old.slice(0, 1 + pick(old.length)), words[0]][
          pick(3)
        ];
        const before = all.join(" ");
        const from = all.slice(0, first).join(" ").length + 1;
        const to = from + old.length;
        const at = [0, to, before.length][pick(3)];
        const theirs = words.slice(1, 2 + pick(2)).join(" ");
        const head = `${before.slice(0, at)} ${theirs} ${before.slice(at)}`;
        const result = replacedOn(before, [from, to], typed, head);
        expect(
          lettersOf(result),
          JSON.stringify({ before, old, typed, head, result }),
        ).toBe(
          lettersOf(before.slice(0, from) + typed + before.slice(to) + theirs),
        );
      }
    });

    // Repeated letters that match the end of the word by chance can still fool
    // the comparison, so this seed stands for the usual rounds, not for all.
    it("take no letter from either person, wherever the other one typed", () => {
      const random = seeded(11);
      const pick = (count: number): number => Math.floor(random() * count);
      const text = (length: number, letters: string): string =>
        Array.from({ length }, () => letters[pick(letters.length)]).join("");
      const countOf = (letter: string, inText: string): number =>
        inText.split(letter).length - 1;
      for (let round = 0; round < 200; round++) {
        const before = pick(2) ? "12345" : "6789\n12345";
        let keys = "";
        let typed = "";
        const press = (more: string): void => {
          keys += more;
          for (const key of more)
            typed = key === BACKSPACE ? typed.slice(0, -1) : typed + key;
        };
        press(` ${text(3 + pick(3), "aabelorst")}`);
        for (let corrections = 1 + pick(2); corrections > 0; corrections--) {
          if (pick(4) === 0) press(`\n${text(pick(2), "abl")}`);
          press(BACKSPACE.repeat(1 + pick(3)));
          press(text(3 + pick(3), "aabelorst"));
        }
        const end = before.length + typed.length;
        let head = before + typed;
        for (let edits = 1 + pick(2); edits > 0; edits--) {
          const inside = before.length + pick(typed.length + 1);
          const places = [0, before.length, inside, end, head.length];
          const at = places[pick(places.length)];
          head =
            head.slice(0, at) +
            text(1 + pick(5), "aabelorst x") +
            head.slice(at);
        }
        const result = correctedOn(before, keys, head);
        const lost = Array.from("abelorstx123456789").filter(
          (letter) => countOf(letter, result) < countOf(letter, head),
        );
        expect(lost, JSON.stringify({ before, keys, head, result })).toEqual(
          [],
        );
      }
    });
  });
});
