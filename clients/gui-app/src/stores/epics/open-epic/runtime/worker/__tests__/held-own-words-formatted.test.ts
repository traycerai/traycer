import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { OwedBodyWork } from "../owed-body-work";
import {
  Writer,
  lines,
  paths,
  seeded,
  shape,
  stage,
  withParagraph,
} from "./held-own-words-harness";

describe.each(paths)("held own words on the %s path", (path) => {
  // The server took the writer's words, and its answer never came.
  describe("words the server took without the writer knowing", () => {
    describe("with a word formatted in between", () => {
      const marks = {
        bold: { bold: {} },
        link: { link: { href: "https://x.io" } },
      };
      const withLeaf = (doc: Y.Doc, change: (leaf: Y.XmlText) => void): void =>
        withParagraph(doc, [0], (paragraph) => {
          const leaf = paragraph.get(0);
          if (!(leaf instanceof Y.XmlText)) throw new Error("expected text");
          change(leaf);
        });
      /** Types `keys` behind `before`, and after `first` of them formats
       * `word`, in the edit that types the next key where `together`. The head
       * has the format only where `isKept`. */
      const formattedOn = (input: {
        readonly before: string;
        readonly keys: string;
        readonly word: string;
        readonly mark: keyof typeof marks;
        readonly first: number;
        readonly together: boolean;
        readonly head: string;
        readonly isKept: boolean;
      }): string => {
        const { before, keys, word, mark, first, together, head } = input;
        const writer = new Writer(lines(101, [before]), 1);
        const format = (doc: Y.Doc, text: string): void =>
          withLeaf(doc, (leaf) =>
            leaf.format(text.indexOf(word), word.length, marks[mark]),
          );
        const type = (at: number): void =>
          withLeaf(writer.doc, (leaf) =>
            leaf.insert(before.length + at, keys[at], {}),
          );
        for (let at = 0; at < keys.length; at++) {
          if (at === first && !together)
            writer.edit(() => format(writer.doc, before + keys));
          writer.edit(() => {
            type(at);
            if (at === first && together) format(writer.doc, before + keys);
          });
        }
        const served = lines(201, [head]);
        if (input.isKept) format(served, head);
        const { after } = stage(path, served, writer.held, new OwedBodyWork());
        return shape(after).join("");
      };

      it.each([
        ["in front", 0, "peer alpha bravo local more"],
        ["behind", 0, "alpha bravo local more peer"],
        ["behind, amid the words", 4, "alpha bravo local more peer"],
      ])(
        "stay once where another person took the bold off and typed %s",
        (_, first, head) => {
          expect(
            formattedOn({
              before: "alpha bravo",
              keys: " local more",
              word: "alpha",
              mark: "bold",
              first,
              together: false,
              head,
              isKept: false,
            }),
          ).toBe(
            `<paragraph>${head.replace("alpha", "<bold>alpha</bold>")}</paragraph>`,
          );
        },
      );

      it("stay once where the space behind an address made it a link, and another person took the link off", () => {
        const address = "https://x.io";
        const head = `see ${address} for more peer`;
        expect(
          formattedOn({
            before: "see",
            keys: ` ${address} for more`,
            word: address,
            mark: "link",
            first: ` ${address}`.length,
            together: true,
            head,
            isKept: false,
          }),
        ).toBe(
          `<paragraph>${head.replace(address, `<link href="${address}">${address}</link>`)}</paragraph>`,
        );
      });

      it("stay once and lose nothing, whatever was formatted and when", () => {
        const random = seeded(5);
        const pick = (count: number): number => Math.floor(random() * count);
        const list = "the end this plan ship small fix then ask next step more";
        for (let round = 0; round < 300; round++) {
          const words = list
            .split(" ")
            .map((word) => ({ word, order: random() }))
            .sort((a, b) => a.order - b.order)
            .map(({ word }) => word);
          const before = words.splice(0, 3).join(" ");
          const keys = ` ${words.splice(0, 1 + pick(3)).join(" ")}`;
          const theirs = words.splice(0, 1 + pick(2)).join(" ");
          const typed = before + keys;
          const first = pick(keys.length);
          const done = typed.slice(0, before.length + first).split(" ");
          const input = {
            before,
            keys,
            word: done[pick(done.length)] || done[0],
            mark: pick(2) ? ("bold" as const) : ("link" as const),
            first,
            together: !pick(2),
            head: pick(2) ? `${theirs} ${typed}` : `${typed} ${theirs}`,
            isKept: !pick(2),
          };
          const result = formattedOn(input);
          expect(
            result.replaceAll(/<[^>]+>/gu, ""),
            JSON.stringify({ ...input, result }),
          ).toBe(input.head);
        }
      });
    });
  });
});
