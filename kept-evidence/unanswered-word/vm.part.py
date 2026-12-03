import sys
s=open(sys.argv[1]).read()
s=s.replace("test-support/successor-body-rig\"","test-support/empty-tmp-rig\"")
i=s.index("  let ordinal = 0;")
rows='''let ordinal = 0;
  const C = COMPUTER_HOST_ID, P = POOL_HOST_ID;
  const A = "zsxa", B = "zsxb", D = "zsxc";
  interface Row {
    readonly label: string;
    /** The pool takes the word and its answer is lost; false: it answers at 198. */
    readonly lost: boolean;
    readonly later: boolean;
    readonly computer: readonly string[];
    readonly receipt: "own" | "pool";
    readonly poolBack?: "before" | "after";
  }
  const both = [`published words ${B} ${A}`, "other line"];
  const rows: readonly Row[] = [
    { label: "1 the VM story", lost: true, later: true, computer: both, receipt: "own" },
    { label: "2 without the word typed after the break", lost: true, later: false, computer: both, receipt: "own" },
    { label: "3 nobody else typed", lost: true, later: true, computer: [`published words ${B}`, "other line"], receipt: "own" },
    { label: "4 nobody else typed, no later word", lost: true, later: false, computer: [`published words ${B}`, "other line"], receipt: "own" },
    { label: "5 the pool never got the word, the other did type", lost: true, later: true, computer: [`published words ${A}`, "other line"], receipt: "own" },
    { label: "6 the pool never got the word, nobody else typed", lost: true, later: true, computer: ["published words", "other line"], receipt: "own" },
    { label: "7 the VM story, the computer's receipt names the pool's document", lost: true, later: true, computer: both, receipt: "pool" },
    { label: "8 the word was answered at 198 before the break", lost: false, later: true, computer: both, receipt: "own" },
    { label: "9 the VM story, the pool's connection is back before the computer is ready", lost: true, later: true, computer: both, receipt: "own", poolBack: "before" },
    { label: "10 the VM story, the pool's connection is back after the move", lost: true, later: true, computer: both, receipt: "own", poolBack: "after" },
  ];
  for (const row of rows)
    it(row.label, async () => {
      ordinal += 1;
      const say = (step: string, scenario: ProofScenario, server: ProofServer | null) => {
        const words = [A, B, D].map((word) => `${word}x${String((scenario.shown() ?? []).join("\\n").split(word).length - 1)}`).join(" ");
        appendFileSync("@@OUT@@", `${row.label} | ${step} | ${scenario.unsynced() ? "UNSYNCED" : "synced"} | by ${String(scenario.shownBy())} | shows ${words} ${JSON.stringify(scenario.shown())} | server ${server === null ? "-" : JSON.stringify(textOf(server.doc, scenario.artifactId))} | ${scenario.trace()}\\n`);
      };
      const scenario = await openProofScenario({
        name: `vm-${String(ordinal)}`,
        hosts: [{ hostId: P, minor: 5 }, { hostId: C, minor: 5 }],
        seed: BASE, seedPosition: 197, openedByApp: new Map(), seedsEveryStream: true,
      });
      const pool = scenario.first;
      pool.answers = !row.lost;
      pool.answerPosition = 198;
      scenario.type(B);
      await scenario.settle();
      if (row.lost)
        for (const { update } of pool.received()) Y.applyUpdate(pool.doc, update);
      scenario.lose(pool);
      await scenario.settle();
      if (row.later) scenario.type(D);
      await scenario.settle();
      say("cut", scenario, null);
      const back = () =>
        scenario.restart(pool, { minor: 5, seed: bodyDoc(scenario.artifactId, [...both], 8800 + ordinal), seedPosition: 199, receiptOfOldDocument: true });
      if (row.poolBack === "before") { pool.answers = true; pool.answerPosition = 200; back(); }
      const computer = await scenario.moveToNext({
        seed: bodyDoc(scenario.artifactId, [...row.computer], 7700 + ordinal),
        seedPosition: 199,
        ...(row.receipt === "own" ? { ownReceipt: true } : { receiptFrom: pool }),
      });
      computer.answerPosition = 201;
      await scenario.settle();
      say("the computer is there", scenario, computer);
      if (row.poolBack === "after") { pool.answers = true; pool.answerPosition = 200; back(); await scenario.settle(); say("the pool is back", scenario, computer); }
      scenario.closeTile();
      await scenario.settle();
      scenario.openTile();
      await scenario.settle();
      say("closed and opened", scenario, computer);
    }, 30_000);
});
'''
s=s[:i]+rows
s='import { appendFileSync } from "node:fs";\n'+s
open(sys.argv[2],"w").write(s.replace("@@OUT@@",sys.argv[3]))
