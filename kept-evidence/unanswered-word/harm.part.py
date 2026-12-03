import sys
s=open(sys.argv[1]).read()
s=s.replace("test-support/successor-body-rig\"","test-support/empty-tmp-rig\"").replace("  openProofScenario,\n","  openProofScenario,\n  replaceWord,\n  typeAtEnd,\n")
i=s.index("  let ordinal = 0;")
rows='''let ordinal = 0;
  const C = COMPUTER_HOST_ID, P = POOL_HOST_ID;
  type Change = (fragment: Y.XmlFragment) => void;
  const append = (index: number, word: string): Change => (fragment) => {
    const element = fragment.get(index);
    const text = element instanceof Y.XmlElement ? element.get(0) : null;
    if (!(text instanceof Y.XmlText)) throw new Error("text");
    text.insert(text.length, ` ${word}`);
  };
  const removeParagraph = (index: number): Change => (fragment) => fragment.delete(index, 1);
  const removeText = (index: number, from: number, length: number): Change => (fragment) => {
    const element = fragment.get(index);
    const text = element instanceof Y.XmlElement ? element.get(0) : null;
    if (!(text instanceof Y.XmlText)) throw new Error("text");
    text.delete(from, length);
  };
  const newParagraph = (words: string): Change => (fragment) => {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(words)]);
    fragment.insert(fragment.length, [paragraph]);
  };
  interface Row {
    readonly label: string;
    readonly change: Change;
    readonly computer: readonly string[];
    readonly position: number;
    /** A word confirmed before: with this position, or without one (null). */
    readonly confirmedAt?: number | null;
    /** What arrives on the computer after the window is there. */
    readonly then?: { readonly change: Change; readonly position: number };
  }
  const rows: readonly Row[] = [
    { label: "a deletes a word, the pool took it", change: removeText(0, 3, 5), computer: ["one three", "two old"], position: 199 },
    { label: "a deletes a word, the pool took it, the other typed there", change: removeText(0, 3, 5), computer: ["one three vo", "two old"], position: 199 },
    { label: "a deletes a word, the pool never got it", change: removeText(0, 3, 5), computer: ["one more three", "two old"], position: 199 },
    { label: "a deletes a word, the pool never got it, the other typed there", change: removeText(0, 3, 5), computer: ["one more three vo", "two old"], position: 199 },
    { label: "a deletes a word, the pool took it, the other typed in the other paragraph", change: removeText(0, 3, 5), computer: ["one three", "two old vo"], position: 199 },
    { label: "b replaces a word, the pool took it", change: (f) => replaceWord(f, "more", "mine"), computer: ["one mine three", "two old"], position: 199 },
    { label: "b replaces a word, the pool took it, the other typed in the other paragraph", change: (f) => replaceWord(f, "more", "mine"), computer: ["one mine three", "two old vo"], position: 199 },
    { label: "c deletes a paragraph, the pool took it", change: removeParagraph(1), computer: ["one more three"], position: 199 },
    { label: "c deletes a paragraph, the pool never got it", change: removeParagraph(1), computer: ["one more three", "two old"], position: 199 },
    { label: "c deletes a paragraph, the pool never got it, the other typed in it", change: removeParagraph(1), computer: ["one more three", "two old vo"], position: 199 },
    { label: "d a new paragraph, the pool took it", change: newParagraph("vnew"), computer: ["one more three", "two old", "vnew"], position: 199 },
    { label: "d a new paragraph, the pool took it, the other typed in the first", change: newParagraph("vnew"), computer: ["one more three vo", "two old", "vnew"], position: 199 },
    { label: "e types in one paragraph, the other deleted that paragraph, the pool never got the word", change: append(1, "vb"), computer: ["one more three"], position: 199 },
    { label: "f types, the other typed elsewhere, the pool never got the word", change: append(0, "vb"), computer: ["one more three", "two old vo"], position: 199 },
    { label: "g types; the window arrives at 198 without the word, the pool's late save comes at 199", change: append(0, "vb"), computer: ["one more three vo", "two old"], position: 198, then: { change: append(0, "vb"), position: 199 } },
    { label: "h the computer is behind (196) and lacks a confirmed word, then reaches 197", change: append(0, "vb"), computer: ["one more three", "two"], position: 196, then: { change: append(1, "old"), position: 197 } },
    { label: "i a word confirmed without a position, then one unanswered; the copy has both and another's word", change: append(0, "vb"), confirmedAt: null, computer: ["one more three vb vo", "two old va"], position: 199 },
    { label: "j a word confirmed without a position, then one unanswered; the copy lacks the confirmed one", change: append(0, "vb"), confirmedAt: null, computer: ["one more three vo", "two old"], position: 199 },
    { label: "k a word confirmed at 198, then one unanswered; the copy is at 197, then at 198", change: append(0, "vb"), confirmedAt: 198, computer: ["one more three vo", "two old"], position: 197, then: { change: append(1, "va"), position: 198 } },
    { label: "l a word confirmed at 198, then one unanswered; the copy is at 199 with all", change: append(0, "vb"), confirmedAt: 198, computer: ["one more three vb vo", "two old va"], position: 199 },
    { label: "m the late save comes in two steps, the window types on between them", change: append(0, "vb"), computer: ["one more three vo", "two old"], position: 198, then: { change: append(0, "vb"), position: 199 } },
  ];
  for (const row of rows)
    it(row.label, async () => {
      ordinal += 1;
      const say = (step: string, scenario: ProofScenario, server: ProofServer) =>
        appendFileSync("@@OUT@@", `${row.label} | ${step} | ${scenario.unsynced() ? "UNSYNCED" : "synced"} | shows ${JSON.stringify(scenario.shown())} | server ${JSON.stringify(textOf(server.doc, scenario.artifactId))}\\n`);
      const scenario = await openProofScenario({
        name: `harm-${String(ordinal)}`,
        hosts: [{ hostId: P, minor: 5 }, { hostId: C, minor: 5 }],
        seed: ["one more three", "two old"], seedPosition: 197, openedByApp: new Map(), seedsEveryStream: true,
      });
      if (row.confirmedAt !== undefined) {
        scenario.first.answerPosition = row.confirmedAt ?? undefined;
        scenario.edit(append(1, "va"));
        await scenario.settle();
      }
      scenario.first.answers = false;
      scenario.edit(row.change);
      await scenario.settle();
      scenario.lose(scenario.first);
      await scenario.settle();
      const computer = await scenario.moveToNext({ seed: bodyDoc(scenario.artifactId, [...row.computer], 7700 + ordinal), seedPosition: row.position, ownReceipt: true });
      computer.answerPosition = 201;
      await scenario.settle();
      say("there", scenario, computer);
      if (row.label.startsWith("m")) { scenario.edit(append(0, "vz")); await scenario.settle(); say("typed on", scenario, computer); }
      if (row.then !== undefined) {
        computer.refresh(row.then.change, { publishedSeq: row.then.position });
        await scenario.settle();
        say("then", scenario, computer);
      }
      expect(textOf(computer.doc, scenario.artifactId).length).toBeGreaterThan(0);
    }, 30_000);
});
'''
s='import { appendFileSync } from "node:fs";\n'+s[:i]+rows
s=s.replace("  typeAtEnd,\n","")
open(sys.argv[2],"w").write(s.replace("@@OUT@@",sys.argv[3]))
