/**
 * A window takes the new copy without stopping its editor, so a key can land at
 * any moment of the move. It is then in more than one capture of the outgoing
 * body, and still belongs on the computer once, in its own line.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  edits,
  openReleaseRig,
  makeBodyFromUpdate,
  paragraphTexts,
  prepareHeldBodyReleaseWorld,
  type BodyEdit,
  type ReleaseRig,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import {
  openFocusRig,
  type FocusRig,
} from "@/lib/registries/test-support/epic-session-focus-at-switch-rig";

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

let restoreWorld: (() => void) | null = null;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  cleanup();
  restoreWorld?.();
  restoreWorld = null;
});

/** Type on the live Pool editor, then seed the returning computer at position 71. */
async function prepareLateKeyHandoff(
  name: string,
  beforeComputerOpens: (
    rig: ReleaseRig,
    isOutgoingBound: () => boolean,
  ) => void | Promise<void>,
) {
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  const lagging = rig.poolSavedUpdate();
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  const applySavedB = edits.applyUpdate(rig.poolSavedUpdate());
  await rig.poolLeaves();
  const outgoing = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  assertTestFixture(outgoing, "expected the mounted pool editor before return");
  await beforeComputerOpens(
    rig,
    () => outgoing.mountedBodyIds?.().includes(rig.artifactId) === true,
  );
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
    makeBody: makeBodyFromUpdate(lagging),
  });
  return { rig, applySavedB };
}

async function expectPlacedOnce(rig: ReleaseRig, line: string): Promise<void> {
  await rig.reaches({ text: [line], order: "exact" });
  const end = rig.snapshot();
  expect(end.poolWrites, "the pool was sent b and nothing else").toBe(1);
  expect(end.unsynced, "the covering ACK settled the placed edits").toBe(false);
  expect(
    end.suspensions.filter((call) => call.endsWith(":true")),
    "the editor was never stopped",
  ).toEqual([]);
}

async function expectUnansweredBranches(
  rig: FocusRig,
  suffixes: readonly string[],
): Promise<void> {
  await waitFor(async () => {
    await rig.servers.drive();
    const lines = rig.text();
    const snapshot = rig.servers.snapshot();
    expect(lines).toHaveLength(2);
    expect(
      lines.some(
        (line) =>
          line.includes("published words vn2a vn2b") && !line.includes("vn2c"),
      ),
    ).toBe(true);
    expect(
      lines.some((line) => suffixes.every((suffix) => line.includes(suffix))),
    ).toBe(true);
    const allText = lines.join(" ");
    for (const suffix of suffixes) {
      expect(allText.split(suffix)).toHaveLength(2);
    }
    expect(snapshot.computer).toEqual(lines);
    expect(snapshot.held).toBeNull();
    expect(snapshot.unsynced).toBe(false);
    expect(snapshot.retained).toBe(0);
    expect(snapshot.carrySources).toBe(0);
  });
}

type Boundary = "before the adoption" | "after the adoption";

/**
 * Calls `atBoundary` once, at a step every move passes: when the worker's reply
 * that admits the placed words reaches the window, which adopts the copy on it,
 * or as soon as the window has adopted the copy.
 */
function tapNextAdoption(boundary: Boundary, atBoundary: () => void): void {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected an installed worker factory");
  let reached = false;
  const reach = () => {
    if (reached) return;
    reached = true;
    atBoundary();
  };
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const prepared = new Set<number>();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        worker.postMessage(message, transfer);
        if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
        const { call, callId } = message;
        if (call.kind !== "body/accept-carry") return;
        if (call.request.admission === "prepare") prepared.add(callId);
        if (
          call.request.admission === "commit" &&
          boundary === "after the adoption"
        )
          queueMicrotask(reach);
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          const frame = event.data;
          if (
            boundary === "before the adoption" &&
            isWorkerToMainFrame(frame) &&
            frame.frame === "result" &&
            prepared.has(frame.callId)
          )
            reach();
          listener(event);
        });
      },
    };
  });
}

/** Keep the worker's prepare result in transit while the real editor types. */
function holdNextPrepareResult(): { ready: Promise<void>; release(): void } {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected an installed worker factory");
  let notify: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    notify = resolve;
  });
  let held: {
    event: BridgeMessageEventLike;
    listener: (event: BridgeMessageEventLike) => void;
  } | null = null;
  let used = false;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const prepared = new Set<number>();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        worker.postMessage(message, transfer);
        if (
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/accept-carry" &&
          message.call.request.admission === "prepare"
        )
          prepared.add(message.callId);
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          const frame = event.data;
          if (
            !used &&
            isWorkerToMainFrame(frame) &&
            frame.frame === "result" &&
            prepared.has(frame.callId)
          ) {
            used = true;
            held = { event, listener };
            notify();
            return;
          }
          listener(event);
        });
      },
    };
  });
  return {
    ready,
    release: () => {
      assertTestFixture(held, "expected a held prepare result");
      const { event, listener } = held;
      held = null;
      listener(event);
    },
  };
}

it.each(
  LATE_KEYS.flatMap((late) =>
    (["before the adoption", "after the adoption"] as const).map(
      (boundary) => ({ ...late, boundary }),
    ),
  ),
)(
  "$label and a next word, typed right $boundary, land once",
  async ({ label, edit, line, boundary }) => {
    let bound: boolean | null = null;
    const { rig, applySavedB } = await prepareLateKeyHandoff(
      `late-key-${label}-${boundary}`.replaceAll(" ", "-"),
      async (editor, isOutgoingBound) => {
        await editor.type(edits.append(0, "vn2c"));
        tapNextAdoption(boundary, () => {
          bound =
            boundary === "before the adoption"
              ? isOutgoingBound()
              : editor.snapshot().shown !== null;
          editor.typeWithoutSending(edit);
          editor.typeWithoutSending(edits.append(0, "vn2e"));
        });
      },
    );
    await rig.computerEdits(applySavedB, 72, "now");
    await rig.send();
    expect(bound, "the live editor crosses the adoption boundary").toBe(true);
    await expectPlacedOnce(rig, line);
  },
  20_000,
);

it("a word typed right after the adoption lands once when the computer drops before it answers", async () => {
  let bound: boolean | null = null;
  const { rig, applySavedB } = await prepareLateKeyHandoff(
    "late-key-computer-drops",
    async (editor) => {
      await editor.type(edits.append(0, "vn2c"));
      editor.computerStopsAnswering();
      tapNextAdoption("after the adoption", () => {
        bound = editor.snapshot().shown !== null;
        editor.typeWithoutSending(edits.append(0, "vn2d"));
      });
    },
  );
  await rig.computerEdits(applySavedB, 72, "now");
  await rig.send();
  expect(bound, "the live editor crosses the adoption boundary").toBe(true);
  expect(rig.computerSaved()).toEqual([`${LINE} vn2c`]);
  expect(rig.snapshot().shown).toEqual([`${LINE} vn2c vn2d`]);
  expect(rig.successorAcknowledgementCount()).toBe(0);
  expect(rig.snapshot().unsynced).toBe(true);
  rig.computerAway();
  await rig.flushComputerWorker();
  await rig.computerComesBack(73, undefined);
  await expectPlacedOnce(rig, `${LINE} vn2c vn2d`);
}, 20_000);

it("late C stays dirty until the returned computer covers position 73", async () => {
  const rig = await openReleaseRig({
    name: "late-key-second-answer",
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  const lagging = rig.poolSavedUpdate();
  await rig.type(edits.append(0, "vn2b"));
  await rig.poolAnswers(72, undefined);
  const savedB = rig.poolSavedUpdate();
  await rig.type(edits.append(0, "vn2d"));
  await rig.poolAnswers(73, undefined);
  await rig.poolLeaves();
  rig.computerStopsAnswering();
  await rig.type(edits.append(0, "vn2c"));
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
    makeBody: makeBodyFromUpdate(lagging),
  });
  await rig.computerEdits(edits.applyUpdate(savedB), 72, "now");
  await rig.drive();
  const pending = rig.snapshot();
  expect(pending.computerWrites).toBe(1);
  expect(pending.unsynced, "the unanswered computer write is still owed").toBe(
    true,
  );
  expect(rig.computerSaved()).toEqual([`${LINE} vn2d vn2c`]);

  const writes = rig.computerBodyLanes().flatMap((lane) => lane.updates);
  expect(writes).toHaveLength(1);
  const probe = makeBodyFromUpdate(lagging)(rig.artifactId, [], 7999);
  const probeBody = probe.getXmlFragment(
    artifactBodyFragmentName(rig.artifactId),
  );
  const applyBToProbe = edits.applyUpdate(savedB);
  applyBToProbe(probeBody);
  for (const frame of writes) Y.applyUpdate(probe, frame.update);
  const carried = paragraphTexts(probeBody);
  expect(carried).toEqual([`${LINE} vn2d vn2c`]);
  probe.destroy();

  await rig.computerEdits(edits.applyUpdate(rig.poolSavedUpdate()), 73, "now");
  expect(rig.snapshot().unsynced).toBe(true);
  rig.computerAway();
  await rig.flushComputerWorker();
  await rig.computerComesBack(73, undefined);
  expect(rig.successorAcknowledgementCount()).toBe(0);
  await rig.reaches({ text: [`${LINE} vn2d vn2c`], order: "exact" });
  expect(rig.computerSaved()).toEqual([`${LINE} vn2d vn2c`]);
  expect(rig.snapshot().computerWrites).toBe(1);
}, 20_000);

it("keeps grouped unanswered keys through a second move before the first answer", async () => {
  const rig = await openReleaseRig({
    name: "grouped-keys-two-moves",
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.otherWindowTypesOnPool("vn2a");
  await rig.type(edits.append(0, "vn2b"));
  await rig.type(edits.append(0, "vn2c"));
  await rig.poolAnswers(72, 1);
  await rig.type(edits.append(0, "vn2d"));
  expect(rig.poolDelivery()).toMatchObject({ inFlight: true, owed: true });
  await rig.poolLeaves();
  const prepare = holdNextPrepareResult();
  rig.computerStopsAnswering();
  await rig.computerSeeds({
    paragraphs: ["published words vn2a"],
    position: 71,
  });
  await rig.type(edits.append(0, "vn2e"));
  await rig.computerEdits(
    edits.after(0, "published words vn2a", "vn2b"),
    72,
    "frame-only",
  );
  const firstMove = rig.drive();
  await prepare.ready;
  rig.typeWithoutSending(edits.append(0, "vn2f"));
  rig.typeWithoutSending(edits.append(0, "vn2g"));
  prepare.release();
  await firstMove;
  await waitFor(async () => {
    await rig.drive();
    const snapshot = rig.snapshot();
    expect(snapshot.computer.join(" ")).toContain("vn2g");
    expect(snapshot.unsynced).toBe(true);
    expect(snapshot.retained).toBeGreaterThan(0);
  });

  rig.holdSecondPoolAnswer();
  await rig.secondPoolSeeds([LINE], 72);
  await waitFor(async () => {
    await rig.drive();
    const snapshot = rig.snapshot();
    expect(snapshot.computer.join(" ")).toContain("vn2g");
    expect(snapshot.unsynced).toBe(true);
    expect(snapshot.retained).toBeGreaterThan(0);
  });
  await rig.answerCurrentServer();
  await waitFor(async () => {
    await rig.drive();
    const snapshot = rig.snapshot();
    const text = snapshot.shown?.join(" ") ?? "";
    for (const suffix of ["vn2c", "vn2d", "vn2e", "vn2f", "vn2g"]) {
      expect(text.split(suffix)).toHaveLength(2);
    }
    expect(snapshot.shown).toEqual(snapshot.computer);
    expect(snapshot.held).toBeNull();
    expect(snapshot.unsynced).toBe(false);
    expect(snapshot.retained).toBe(0);
    expect(snapshot.carrySources).toBe(0);
  });
}, 20_000);

it.each([
  { label: "confirmed", answerAll: true },
  { label: "unanswered", answerAll: false },
])(
  "places a real editor's late key once when earlier work is $label",
  async ({ answerAll }) => {
    const rig: FocusRig = await openFocusRig({
      name: "real-editor-late-tail-after-prepare",
      paragraphs: ["published words"],
      staysOnComputer: false,
      minors: { pool: 5, computer: 5 },
    });
    const servers = rig.servers;
    servers.otherWindowTypesOnPool("vn2a");
    const lagging = servers.poolSavedUpdate();
    await rig.clickInto(0, rig.text()[0]?.length ?? 0);
    await rig.typeKeys(" vn2b");
    if (answerAll) await rig.poolAnswersAll(72);
    else await servers.poolAnswers(72, undefined);
    expect(servers.poolDelivery()).toMatchObject({
      inFlight: !answerAll,
      owed: !answerAll,
    });
    await servers.poolLeaves();
    const prepare = holdNextPrepareResult();
    await servers.computerSeeds({
      paragraphs: ["published words vn2a"],
      position: 71,
      ...(answerAll ? { makeBody: makeBodyFromUpdate(lagging) } : {}),
    });
    await rig.clickInto(0, rig.text()[0]?.length ?? 0);
    await rig.typeKeys(" vn2c");
    const root = rig.editorRoot();
    assertTestFixture(root, "expected the mounted editor root");
    const outgoing = __getOpenEpicRegistryForTests().heldArtifactBody(
      "epic-real-editor-late-tail-after-prepare",
      servers.artifactId,
    )?.source;
    assertTestFixture(outgoing, "expected the outgoing held source");
    await servers.computerEdits(
      answerAll
        ? edits.applyUpdate(servers.poolSavedUpdate())
        : edits.after(0, "published words vn2a", "vn2b"),
      72,
      "frame-only",
    );
    await prepare.ready;
    try {
      const before = outgoing.readOwedBodyCuts?.(servers.artifactId) ?? [];
      await rig.typeKeys(" vn2d");
      const after = outgoing.readOwedBodyCuts?.(servers.artifactId) ?? [];
      expect(after.length).toBeGreaterThan(before.length);
      expect(after.at(-1)?.capture()).not.toBeNull();
    } finally {
      prepare.release();
    }
    await servers.drive();
    if (answerAll) {
      await rig.reaches(["published words vn2a vn2b vn2c vn2d"]);
    } else {
      await expectUnansweredBranches(rig, ["vn2c", "vn2d"]);
    }
    expect(rig.editorRoot()).toBe(root);
    expect(servers.snapshot().computerWrites).toBe(1);
    await rig.typeKeys(" vn2e");
    await servers.send();
    if (answerAll) {
      await rig.reaches(["published words vn2a vn2b vn2c vn2d vn2e"]);
    } else {
      await expectUnansweredBranches(rig, ["vn2c", "vn2d", "vn2e"]);
    }
    expect(rig.editorRoot()).toBe(root);
  },
  20_000,
);

async function openHeldSuccessor(
  name: string,
  readOnly: boolean,
): Promise<FocusRig> {
  const rig = await openFocusRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  await rig.clickInto(0, "published words".length);
  await rig.typeKeys(" vn3a");
  expect(rig.editorRoot()?.getAttribute("contenteditable")).toBe("true");
  await rig.servers.poolLeaves();
  await rig.servers.computerSeeds({
    paragraphs: ["published words"],
    position: 71,
    ...(readOnly ? { readOnly: true as const } : {}),
  });
  const registry = __getOpenEpicRegistryForTests();
  const held = registry.heldArtifactBody(
    `epic-${name}`,
    rig.servers.artifactId,
  );
  assertTestFixture(held, "expected the outgoing body to remain held");
  const active = registry.peek(`epic-${name}`);
  assertTestFixture(active, "expected the successor");
  expect(active.store.getState().permissionRole).toBe("owner");
  expect(
    active.store.getState().artifactRooms.readOnlyByArtifactId?.[
      rig.servers.artifactId
    ] === true,
  ).toBe(readOnly);
  return rig;
}

it("keeps a held writable editor accepting keys while the successor is read-only", async () => {
  const rig = await openHeldSuccessor("held-read-only-editor", true);
  expect(rig.editorRoot()?.getAttribute("contenteditable")).toBe("true");
  await rig.typeKeys(" vn3b");
  expect(rig.text().join(" ")).toContain("vn3a vn3b");
}, 20_000);

it("stops the held editor when the successor revokes access", async () => {
  const rig = await openHeldSuccessor("held-revoked-editor", true);
  const registry = __getOpenEpicRegistryForTests();
  const held = registry.heldArtifactBody(
    "epic-held-revoked-editor",
    rig.servers.artifactId,
  );
  const active = registry.peek("epic-held-revoked-editor");
  assertTestFixture(held, "expected the held editor source");
  assertTestFixture(active, "expected the active successor");
  expect(
    held.source.store.getState().displayedWriterByArtifactId[
      rig.servers.artifactId
    ],
  ).toBe("writable");
  const sourceAtRevocation: ("writable" | "lost" | undefined)[] = [];
  const stop = active.store.subscribe((state) => {
    if (state.accessLost)
      sourceAtRevocation.push(
        held.source.store.getState().displayedWriterByArtifactId[
          rig.servers.artifactId
        ],
      );
  });
  expect(rig.editorRoot()?.getAttribute("contenteditable")).toBe("true");
  await rig.servers.computerRevokesAccess();
  stop();
  expect(sourceAtRevocation).toContain("lost");
  expect(sourceAtRevocation.every((value) => value === "lost")).toBe(true);
  await waitFor(() =>
    expect(rig.editorRoot()?.getAttribute("contenteditable")).toBe("false"),
  );
  const before = rig.text();
  await rig.typeKeys(" vn3b");
  expect(rig.text()).toEqual(before);
}, 20_000);

it("keeps the editor writable when the pool seals during a pending return", async () => {
  const name = "sealed-pool-pending-return";
  const rig = await openFocusRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  await rig.clickInto(0, "published words".length);
  const root = rig.editorRoot();
  assertTestFixture(root, "expected the editor root");
  expect(root.getAttribute("contenteditable")).toBe("true");
  const source = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  assertTestFixture(source, "expected the pool source");
  const writerValues: ("writable" | "lost" | undefined)[] = [];
  const stop = source.store.subscribe((state) => {
    writerValues.push(
      state.displayedWriterByArtifactId[rig.servers.artifactId],
    );
  });
  expect(
    source.store.getState().displayedWriterByArtifactId[rig.servers.artifactId],
  ).toBe("writable");
  const previousValues: (string | null)[] = [];
  const observer = new MutationObserver((records) => {
    previousValues.push(...records.map((record) => record.oldValue));
  });
  observer.observe(root, {
    attributes: true,
    attributeFilter: ["contenteditable"],
    attributeOldValue: true,
  });
  await rig.servers.beginComputerReturn();
  expect(
    getEpicSessionController().readEntryStatusForTests(`epic-${name}`)
      ?.hasPendingSuccessor,
  ).toBe(true);
  await rig.servers.sealPool();
  stop();
  previousValues.push(
    ...observer.takeRecords().map((record) => record.oldValue),
  );
  observer.disconnect();
  expect(writerValues.every((value) => value === "writable")).toBe(true);
  expect(
    source.store.getState().displayedWriterByArtifactId[rig.servers.artifactId],
  ).toBe("writable");
  expect(root.getAttribute("contenteditable")).toBe("true");
  expect(previousValues).not.toContain("false");
  await rig.typeKeys(" vn3c");
  expect(rig.text().join(" ")).toContain("vn3c");
}, 20_000);

it("stops the editor when access is revoked during a pending return", async () => {
  const name = "revoked-during-pending-return";
  const rig = await openFocusRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  await rig.clickInto(0, "published words".length);
  await rig.servers.beginComputerReturn();
  expect(
    getEpicSessionController().readEntryStatusForTests(`epic-${name}`)
      ?.hasPendingSuccessor,
  ).toBe(true);
  const root = rig.editorRoot();
  assertTestFixture(root, "expected the editor root");
  expect(root.getAttribute("contenteditable")).toBe("true");
  await rig.servers.poolRevokesAccess();
  expect(
    !root.isConnected || root.getAttribute("contenteditable") === "false",
  ).toBe(true);
}, 20_000);

it("keeps an already read-only editor read-only when a return starts", async () => {
  const name = "read-only-before-pending-return";
  const rig = await openFocusRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  await rig.servers.sealPool();
  expect(rig.editorRoot()?.getAttribute("contenteditable")).toBe("false");
  await rig.servers.beginComputerReturn();
  expect(
    getEpicSessionController().readEntryStatusForTests(`epic-${name}`)
      ?.hasPendingSuccessor,
  ).toBe(true);
  expect(rig.editorRoot()?.getAttribute("contenteditable")).toBe("false");
  const before = rig.text();
  await rig.typeKeys(" vn3d");
  expect(rig.text()).toEqual(before);
}, 20_000);

it("honors the pool's read-only state when the pending return is abandoned", async () => {
  const name = "sealed-pool-return-abandoned";
  const rig = await openFocusRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  const source = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  assertTestFixture(source, "expected the pool source");
  await rig.servers.beginComputerReturn();
  await rig.servers.sealPool();
  expect(
    source.store.getState().displayedWriterByArtifactId[rig.servers.artifactId],
  ).toBe("writable");
  await rig.servers.abandonComputerReturn();
  await waitFor(() =>
    expect(
      source.store.getState().displayedWriterByArtifactId[
        rig.servers.artifactId
      ],
    ).toBe("lost"),
  );
  expect(rig.editorRoot()?.getAttribute("contenteditable")).toBe("false");
}, 20_000);

it("shows a served read-only successor as read-only", async () => {
  const name = "served-read-only-successor";
  const rig = await openFocusRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  const registry = __getOpenEpicRegistryForTests();
  const source = registry.peek(`epic-${name}`);
  assertTestFixture(source, "expected the pool source");
  const values: ("writable" | "lost" | undefined)[] = [];
  const stop = source.store.subscribe((state) => {
    values.push(state.displayedWriterByArtifactId[rig.servers.artifactId]);
  });
  expect(rig.editorRoot()?.getAttribute("contenteditable")).toBe("true");
  await rig.servers.poolLeaves();
  await rig.servers.computerSeeds({
    paragraphs: ["published words"],
    position: 71,
    readOnly: true,
  });
  await waitFor(() =>
    expect(
      registry.heldArtifactBody(`epic-${name}`, rig.servers.artifactId),
    ).toBeNull(),
  );
  stop();
  expect(values).not.toContain("lost");
  await waitFor(() =>
    expect(rig.editorRoot()?.getAttribute("contenteditable")).toBe("false"),
  );
  const before = rig.text();
  await rig.typeKeys(" vn3f");
  expect(rig.text()).toEqual(before);
}, 20_000);

it("completes the hand-over during a composition and carries its characters once", async () => {
  const name = "composition-at-hand-over";
  const rig = await openFocusRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  const root = rig.editorRoot();
  assertTestFixture(root, "expected the editor");
  await rig.clickInto(0, "published words".length);
  const text = root.querySelector("p")?.firstChild;
  if (!(text instanceof Text)) throw new Error("expected the paragraph text");
  const compose = (typed: string) =>
    act(() => {
      text.data = `published words${typed}`;
      for (const type of ["beforeinput", "input"])
        root.dispatchEvent(
          new InputEvent(type, {
            bubbles: true,
            isComposing: true,
            inputType: "insertCompositionText",
          }),
        );
    });
  act(() => {
    root.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
  });
  compose(" vn3");
  await rig.servers.poolLeaves();
  await rig.servers.computerSeeds({
    paragraphs: ["published words"],
    position: 71,
  });
  await waitFor(() =>
    expect(
      __getOpenEpicRegistryForTests().heldArtifactBody(
        `epic-${name}`,
        rig.servers.artifactId,
      ),
    ).toBeNull(),
  );
  compose(" vn3a");
  act(() => {
    root.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true, data: " vn3a" }),
    );
  });
  await rig.reaches(["published words vn3a"]);
}, 20_000);

it.each(LATE_KEYS)(
  "$label and a next word, typed while prepare is held, land once",
  async ({ label, edit, line }) => {
    const gate: { prepare: { ready: Promise<void>; release(): void } | null } =
      {
        prepare: null,
      };
    const { rig, applySavedB } = await prepareLateKeyHandoff(
      `late-key-${label.replaceAll(" ", "-")}`,
      (editor) => {
        editor.typeWithoutSending(edits.append(0, "vn2c"));
        gate.prepare = holdNextPrepareResult();
      },
    );
    const prepare = gate.prepare;
    assertTestFixture(prepare, "expected the prepare gate");
    await rig.computerEdits(applySavedB, 72, "frame-only");
    const moved = rig.drive();
    await prepare.ready;
    expect(
      rig.snapshot().shown !== null,
      "the tile still shows a mounted body",
    ).toBe(true);
    rig.typeWithoutSending(edit);
    rig.typeWithoutSending(edits.append(0, "vn2e"));
    prepare.release();
    await moved;
    await expectPlacedOnce(rig, line);
  },
  20_000,
);
