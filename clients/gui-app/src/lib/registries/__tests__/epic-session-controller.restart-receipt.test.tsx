/**
 * A document on the chain, the window staying with its computer. The window
 * sent `vda`, the computer took it and its answer was lost, the person typed
 * `vdb` while the computer was away, and the computer comes back with a new
 * document id and a copy that has `vda`. A receipt in that copy, for the
 * document the window wrote to, says the copy has what the window sent: the
 * window then sends only what it wrote since. A receipt that does not cover
 * `vda` does not say that, and the window sends its whole line again.
 */
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  COMPUTER_HOST_ID,
  openProofScenario,
  textOf,
  typeAtEndOf,
  useProofWorld,
  type ProofScenario,
  type ProofServer,
} from "@/lib/registries/test-support/successor-body-rig";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
}));

const BASE = ["published words", "other line"] as const;

function copyOfDoc(doc: Y.Doc, clientId: number): Y.Doc {
  const copy = new Y.Doc();
  copy.clientID = clientId;
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return copy;
}

/** What the window sent the computer since `before` batches, as text. */
function sentSince(server: ProofServer, before: number): string {
  return server
    .received()
    .slice(before)
    .map(({ update }) => new TextDecoder().decode(update))
    .join("|");
}

describe("the computer restarts after a word in flight, with more typed while it was away", () => {
  useProofWorld();

  interface Row {
    readonly name: string;
    /** The computer took `vda` before its answer was lost. */
    readonly onDisk: boolean;
    /** The person typed `vd0` first and the computer answered it. */
    readonly earlierBatch: boolean;
    readonly receipt:
      | "the old copy"
      | "the copy before vda"
      | "another window's copy";
  }

  async function restartWith(row: Row, label: string) {
    const scenario: ProofScenario = await openProofScenario({
      name: `restart-receipt-${label}`,
      hosts: [{ hostId: COMPUTER_HOST_ID, minor: 5 }],
      seed: BASE,
      seedPosition: 10,
      openedByApp: new Map(),
    });
    const [server] = scenario.servers();
    if (row.earlierBatch) {
      scenario.type("vd0");
      await scenario.settle();
    }
    const beforeVda = copyOfDoc(server.doc, 9300);
    server.answers = false;
    scenario.type("vda");
    await scenario.settle();
    if (row.onDisk)
      for (const { update } of server
        .received()
        .slice(row.earlierBatch ? 1 : 0))
        Y.applyUpdate(server.doc, update);
    scenario.lose(server);
    scenario.type("vdb");
    await scenario.settle();

    const another = copyOfDoc(beforeVda, 9400);
    typeAtEndOf(another.getXmlFragment(scenario.fragmentName), 1, "vq");
    const receipt = {
      "the old copy": server.doc,
      "the copy before vda": beforeVda,
      "another window's copy": another,
    }[row.receipt];
    const sentBefore = server.received().length;
    scenario.restart(server, {
      minor: 5,
      seed: copyOfDoc(server.doc, 9100),
      seedPosition: row.onDisk ? 11 : 10,
      receipt,
    });
    server.answers = true;
    await scenario.settle();
    return { scenario, server, sent: sentSince(server, sentBefore) };
  }

  it("holds one line, and sends only the later word, when the receipt covers the word in flight", async () => {
    const { scenario, server, sent } = await restartWith(
      { name: "", onDisk: true, earlierBatch: false, receipt: "the old copy" },
      "covered",
    );

    expect(scenario.shown()).toEqual(["published words vda vdb", "other line"]);
    expect(textOf(server.doc, scenario.artifactId)).toEqual([
      "published words vda vdb",
      "other line",
    ]);
    expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
    expect(scenario.unsynced()).toBe(false);
    expect(sent).toContain("vdb");
    expect(sent).not.toContain("vda");
  });

  it.each([
    {
      name: "a receipt that is another window's copy",
      row: {
        name: "",
        onDisk: true,
        earlierBatch: false,
        receipt: "another window's copy",
      } satisfies Row,
    },
    {
      name: "a receipt that covers only an earlier batch than vda",
      row: {
        name: "",
        onDisk: true,
        earlierBatch: true,
        receipt: "the copy before vda",
      } satisfies Row,
    },
  ])(
    "$name does not keep the window from sending the word in flight",
    async ({ row }) => {
      const { scenario, sent } = await restartWith(row, row.receipt);

      const prefix = row.earlierBatch
        ? "published words vd0"
        : "published words";
      expect(scenario.shown()).toContain(`${prefix} vda vdb`);
      expect(scenario.unsynced()).toBe(false);
      expect(sent).toContain("vda");
    },
  );

  it("keeps one line when the computer does not have the word in flight, with a receipt of its old copy", async () => {
    const { scenario, server, sent } = await restartWith(
      { name: "", onDisk: false, earlierBatch: false, receipt: "the old copy" },
      "lost",
    );

    expect(scenario.shown()).toEqual(["published words vda vdb", "other line"]);
    expect(textOf(server.doc, scenario.artifactId)).toEqual([
      "published words vda vdb",
      "other line",
    ]);
    expect(scenario.unsynced()).toBe(false);
    expect(sent).toContain("vda");
  });
});
