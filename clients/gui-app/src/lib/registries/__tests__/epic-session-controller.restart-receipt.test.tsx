/**
 * A document on the chain, the window staying with its computer. The window
 * sent a batch (`vda`), the computer took it and its answer was lost, the
 * person typed `vdb` while the computer was away, and the computer comes back
 * with a new document id and a copy that has `vda`. The computer's receipt
 * names the old document and holds the batch that was sent and not answered:
 * the batch counts as confirmed, and only what was typed after it is placed,
 * once. A receipt that does not hold the batch changes nothing: the document
 * ends as it does without a receipt.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import * as Y from "yjs";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  COMPUTER_HOST_ID,
  openProofScenario,
  textOf,
  type ProofScenario,
  type ProofServer,
} from "@/lib/registries/test-support/successor-body-rig";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";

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

/** What was sent the computer since `before` batches, as text. */
function sentSince(server: ProofServer, before: number): string {
  return server
    .received()
    .slice(before)
    .map(({ update }) => new TextDecoder().decode(update))
    .join("|");
}

/** The first paragraph's last word is taken out: a change that moves no clock. */
function deleteLastWord(fragment: Y.XmlFragment): void {
  const paragraph = fragment.get(0);
  if (!(paragraph instanceof Y.XmlElement))
    throw new Error("expected a paragraph");
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText)) throw new Error("expected text");
  const line = String(text.toJSON());
  const at = line.lastIndexOf(" ");
  text.delete(at, line.length - at);
}

describe("the computer restarts after a batch in flight", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    vi.restoreAllMocks();
  });

  interface Row {
    /** The computer took the batch before its answer was lost. */
    readonly onDisk: boolean;
    /** The person typed `vd0` first and the computer answered it. */
    readonly earlierBatch: boolean;
    /** The batch in flight takes a word out of the line, and types none. */
    readonly deletion: boolean;
    /** The person types `vdb` while the computer is away. */
    readonly typedAfter: boolean;
    readonly receipt:
      | "the old copy"
      | "the copy before the batch"
      | "another document's copy";
  }

  const COVERED: Row = {
    onDisk: true,
    earlierBatch: false,
    deletion: false,
    typedAfter: true,
    receipt: "the old copy",
  };

  let ordinal = 0;
  async function restartWith(row: Row) {
    ordinal += 1;
    const scenario: ProofScenario = await openProofScenario({
      name: `restart-receipt-${String(ordinal)}`,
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
    const beforeBatch = copyOfDoc(server.doc, 9300);
    const answered = server.received().length;
    server.answers = false;
    if (row.deletion) scenario.editBody(deleteLastWord);
    else scenario.type("vda");
    await scenario.settle();
    if (row.onDisk)
      for (const { update } of server.received().slice(answered))
        Y.applyUpdate(server.doc, update);
    scenario.lose(server);
    if (row.typedAfter) {
      scenario.type("vdb");
      await scenario.settle();
    }

    const copy = {
      "the old copy": server.doc,
      "the copy before the batch": beforeBatch,
      "another document's copy": server.doc,
    }[row.receipt];
    const sentBefore = server.received().length;
    scenario.restart(server, {
      minor: 5,
      seed: copyOfDoc(server.doc, 9100),
      seedPosition: row.onDisk ? 11 : 10,
      receipt: {
        copy,
        document:
          row.receipt === "another document's copy"
            ? "another one"
            : "the old one",
      },
    });
    server.answers = true;
    await scenario.settle();
    return {
      scenario,
      server,
      writes: server.received().length - sentBefore,
      sent: sentSince(server, sentBefore),
      sentUpdates: server
        .received()
        .slice(sentBefore)
        .map(({ update }) => update),
    };
  }

  it("holds one line, and places only what was typed after the batch, when the receipt holds the batch", async () => {
    const { scenario, server, writes, sent } = await restartWith(COVERED);

    expect(scenario.shown()).toEqual(["published words vda vdb", "other line"]);
    expect(textOf(server.doc, scenario.artifactId)).toEqual([
      "published words vda vdb",
      "other line",
    ]);
    expect(scenario.shownBy()).toBe(COMPUTER_HOST_ID);
    expect(scenario.unsynced()).toBe(false);
    expect(writes).toBe(1);
    expect(sent).toContain("vdb");
    expect(sent).not.toContain("vda");
  });

  it("holds one line when the batch was a word taken out, which moves no clock", async () => {
    const { scenario, server, sentUpdates } = await restartWith({
      ...COVERED,
      deletion: true,
    });

    expect(scenario.shown()).toEqual(["published vdb", "other line"]);
    expect(textOf(server.doc, scenario.artifactId)).toEqual([
      "published vdb",
      "other line",
    ]);
    expect(scenario.unsynced()).toBe(false);
    // A write that only says again that the range is deleted has no content.
    const withContent = sentUpdates.filter(
      (update) => Y.decodeUpdate(update).structs.length > 0,
    );
    expect(withContent).toHaveLength(1);
    const [written] = withContent;
    const text = new TextDecoder().decode(written);
    expect(text).toContain("vdb");
    expect(text).not.toContain("published");
  });

  it("holds one line, reads synced and sends nothing when only the batch was sent and nothing was typed after it", async () => {
    const { scenario, server, writes } = await restartWith({
      ...COVERED,
      typedAfter: false,
    });

    expect(scenario.shown()).toEqual(["published words vda", "other line"]);
    expect(textOf(server.doc, scenario.artifactId)).toEqual([
      "published words vda",
      "other line",
    ]);
    expect(scenario.unsynced()).toBe(false);
    expect(writes).toBe(0);
  });

  // The rows below stay as they are without a receipt.
  it("guard: a receipt for another document does not stand for the batch", async () => {
    const { scenario, server } = await restartWith({
      ...COVERED,
      receipt: "another document's copy",
    });

    expect(scenario.shown()).toEqual([
      "published words vda",
      "published words vda vdb",
      "other line",
    ]);
    expect(textOf(server.doc, scenario.artifactId)).toEqual(scenario.shown());
    expect(scenario.unsynced()).toBe(false);
  });

  it("guard: a receipt that holds only an earlier batch does not stand for the batch", async () => {
    const { scenario, server } = await restartWith({
      ...COVERED,
      earlierBatch: true,
      receipt: "the copy before the batch",
    });

    expect(scenario.shown()).toEqual([
      "published words vd0 vda",
      "published words vd0 vda vdb",
      "other line",
    ]);
    expect(textOf(server.doc, scenario.artifactId)).toEqual(scenario.shown());
    expect(scenario.unsynced()).toBe(false);
  });

  it("guard: the line is there once when the computer does not have the batch", async () => {
    const { scenario, server, sent } = await restartWith({
      ...COVERED,
      onDisk: false,
    });

    expect(scenario.shown()).toEqual(["published words vda vdb", "other line"]);
    expect(textOf(server.doc, scenario.artifactId)).toEqual([
      "published words vda vdb",
      "other line",
    ]);
    expect(scenario.unsynced()).toBe(false);
    expect(sent).toContain("vda");
  });
});
