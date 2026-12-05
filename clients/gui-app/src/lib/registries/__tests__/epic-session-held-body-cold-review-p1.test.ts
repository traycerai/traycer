import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  edits,
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";

let restoreWorld: (() => void) | null = null;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  restoreWorld?.();
  restoreWorld = null;
});

function observeBodyUpdateAttachments(
  observe: (attachment: string | undefined) => void,
): void {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(
    spawn,
    "expected worker factory for body update observation",
  );
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        if (
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/update"
        ) {
          observe(message.call.request.attachment);
        }
        worker.postMessage(message, transfer);
      },
    };
  });
}

function assertXmlElement(
  value: unknown,
  message: string,
): asserts value is Y.XmlElement {
  if (!(value instanceof Y.XmlElement)) throw new Error(message);
}

function assertEither<T>(condition: boolean, yes: () => T, no: () => T): T {
  return condition ? yes() : no();
}

it("carries an old-attachment cut through reattach and a later pool move", async () => {
  const name = "cold-review-old-attachment-cut";
  const epicId = `epic-${name}`;
  const registry = __getOpenEpicRegistryForTests();
  const bodyUpdateAttachments: (string | undefined)[] = [];
  observeBodyUpdateAttachments((attachment) =>
    bodyUpdateAttachments.push(attachment),
  );
  const rig = await openReleaseRig({
    name,
    paragraphs: ["synthetic base"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  await rig.poolLeaves();
  await rig.computerSeeds({ paragraphs: ["synthetic base"], position: 72 });
  const source = registry.peek(epicId);
  assertTestFixture(source, "expected computer source");
  const original = source.getDisplayedBodyTarget?.(rig.artifactId);
  assertTestFixture(original, "expected original computer grant");

  rig.computerAway();
  rig.typeWithoutSending(edits.append(0, "old attachment edit"));
  await rig.send();
  const oldCut = source.readOwedBodyCuts?.(rig.artifactId)[0];
  assertTestFixture(oldCut, "expected old attachment cut");
  expect(oldCut.attachment).toBe(original.attachment);

  await rig.computerComesBack(72, false);
  await rig.send();
  const reattached = source.getDisplayedBodyTarget?.(rig.artifactId);
  assertTestFixture(reattached, "expected reattached computer grant");
  expect(reattached.docGuid).toBe(original.docGuid);
  expect(reattached.attachment).not.toBe(original.attachment);
  expect(rig.computerSaved()).toEqual(["synthetic base"]);
  expect(oldCut.isOwed()).toBe(true);
  expect(source.readOwedBodyCuts?.(rig.artifactId)).toContain(oldCut);

  const fragment = source.store.getState().getArtifactFragment(rig.artifactId);
  assertTestFixture(fragment, "expected reattached source fragment");
  rig.typeWithoutSending((target) => {
    edits.remove(0, "old attachment edit")(target);
    edits.append(0, "new attachment correction")(target);
  });
  await rig.send();
  const currentCut = source
    .readOwedBodyCuts?.(rig.artifactId)
    .find((cut) => cut.attachment === reattached.attachment);
  assertTestFixture(
    currentCut,
    "expected correction cut on reattached attachment",
  );

  const readTail = vi.spyOn(source, "readRendererBodyTail");
  rig.holdSecondPoolAnswer();
  expect(
    bodyUpdateAttachments.filter(
      (attachment) => attachment === reattached.attachment,
    ),
  ).toHaveLength(0);
  await rig.secondPoolSeeds(
    ["synthetic base synthetic conflicting successor"],
    72,
  );
  expect(source.readOwedBodyCuts?.(rig.artifactId)).toContain(currentCut);
  const heldAfterSeed = registry.heldArtifactBody(epicId, rig.artifactId);
  const held = heldAfterSeed;
  assertEither(
    held !== null,
    () => {
      assertTestFixture(held, "expected held source");
      expect(held.source).toBe(source);
      expect(readTail.mock.calls.at(-1)?.[2].attachment).toBe(
        reattached.attachment,
      );
      expect(readTail.mock.calls.at(-1)?.[3]).not.toContain(oldCut);
      expect(readTail.mock.results.at(-1)?.value).toBeNull();
      expect(
        registry.bodyProgressForTests(epicId, rig.artifactId)?.awaiting,
      ).toBe("proof");
    },
    () => {
      expect(registry.bodyCarrySources(epicId)).toContain(source);
      expect(source.readOwedBodyCuts?.(rig.artifactId)).toContain(oldCut);
      expect(source.readOwedBodyCuts?.(rig.artifactId)).toContain(currentCut);
      expect(
        rig.computerSaved().join(" ").split("new attachment correction"),
      ).toHaveLength(2);
    },
  );

  await rig.computerEdits(
    edits.append(0, "synthetic same-target proof"),
    73,
    "now",
  );
  expect(readTail.mock.calls.length).toBeGreaterThan(0);
  if (heldAfterSeed !== null)
    expect(source.readOwedBodyCuts?.(rig.artifactId)).not.toContain(oldCut);
  await rig.answerCurrentServer();
  expect(source.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(0);
  const savedParagraphs = rig.computerSaved();
  const shownParagraphs = rig.snapshot().shown;
  expect(shownParagraphs).toEqual(savedParagraphs);
  const saved = savedParagraphs.join(" ");
  expect(saved).not.toContain("old attachment edit");
  expect(saved.split("new attachment correction")).toHaveLength(2);
  expect(saved.split("synthetic same-target proof")).toHaveLength(2);
  expect(rig.snapshot().computerWrites).toBe(1);
  readTail.mockRestore();
});

it("retries after successive input refusals and commits after an input gap", async () => {
  const name = "cold-review-continuous-prepare-tail";
  const rig = await openReleaseRig({
    name,
    paragraphs: ["synthetic anchor", "synthetic alpha", "synthetic bravo"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  rig.typeWithoutSending((root) => {
    const alpha = root.get(1);
    const bravo = root.get(2);
    const prefix = new Y.XmlElement("paragraph");
    prefix.insert(0, [new Y.XmlText("synthetic local prefix")]);
    root.doc?.transact(() => {
      root.insert(0, [prefix]);
      assertXmlElement(alpha, "expected alpha source paragraph");
      assertXmlElement(bravo, "expected bravo source paragraph");
      const alphaText = alpha.get(0);
      const bravoText = bravo.get(0);
      if (!(alphaText instanceof Y.XmlText))
        throw new Error("expected alpha source text");
      if (!(bravoText instanceof Y.XmlText))
        throw new Error("expected bravo source text");
      alphaText.insert(alphaText.length, "-source");
      bravoText.insert(bravoText.length, "-source");
    });
  });
  await rig.send();
  await rig.poolAnswers(72, 0);

  const spawn = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(spawn, "expected worker factory");
  let replyCount = 0;
  let append = (_word: string) => {};
  let injectorArmed = true;
  let commitWhileArmed = false;
  let prepareRepliesAtCommit = 0;
  let cancelCount = 0;
  const admissions: string[] = [];
  const prepareResults: string[] = [];
  const appended: string[] = [];
  const heldReplies: {
    readonly event: BridgeMessageEventLike;
    readonly listener: (event: BridgeMessageEventLike) => void;
  }[] = [];
  const heldReplyWaiters: (() => void)[] = [];
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const prepareIds = new Set<number>();
    return {
      ...worker,
      postMessage: (message, transfer) => {
        if (
          isMainToWorkerFrame(message) &&
          message.frame === "call" &&
          message.call.kind === "body/accept-carry"
        ) {
          const admission = message.call.request.admission ?? "unmanaged";
          admissions.push(admission);
          if (admission === "prepare") prepareIds.add(message.callId);
          if (admission === "cancel") cancelCount += 1;
          if (admission === "commit") {
            commitWhileArmed = injectorArmed;
            prepareRepliesAtCommit = replyCount;
          }
        }
        worker.postMessage(message, transfer);
      },
      addEventListener: (type, listener) => {
        worker.addEventListener(type, (event: BridgeMessageEventLike) => {
          const frame = event.data;
          if (
            isWorkerToMainFrame(frame) &&
            frame.frame === "result" &&
            prepareIds.delete(frame.callId)
          ) {
            let result: string = frame.result.outcome;
            if (
              frame.result.outcome === "ok" &&
              "admitted" in frame.result.value
            ) {
              result = frame.result.value.admitted ? "admitted" : "refused";
            }
            prepareResults.push(result);
            if (
              frame.result.outcome === "ok" &&
              "admitted" in frame.result.value &&
              frame.result.value.admitted
            ) {
              replyCount += 1;
              heldReplies.push({ event, listener });
              heldReplyWaiters.shift()?.();
              return;
            }
          }
          listener(event);
        });
      },
    };
  });
  await rig.poolLeaves();

  await rig.computerSeeds({
    paragraphs: ["synthetic anchor", "synthetic alpha", "synthetic bravo"],
    position: 71,
  });
  await rig.computerEdits(() => {}, 72, "now");
  const takeHeldReply = async () => {
    await vi.waitFor(
      () => {
        if (heldReplies.length > 0) return;
        throw new Error(
          `prepare reply absent: replies=${replyCount}, cancels=${cancelCount}, prepares=${admissions.filter((admission) => admission === "prepare").length}, commits=${admissions.filter((admission) => admission === "commit").length}`,
        );
      },
      { timeout: 5_000 },
    );
    const heldReply = heldReplies.shift();
    assertTestFixture(heldReply, "expected the prepare result to be held");
    return heldReply;
  };
  const readHeld = () =>
    __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    );
  await vi.waitFor(() => expect(readHeld()).not.toBeNull());
  const held = readHeld();
  assertTestFixture(
    held,
    "expected outgoing body to remain held during the move",
  );
  const fragment = held.source.store
    .getState()
    .getArtifactFragment(rig.artifactId);
  assertTestFixture(fragment, "expected the held outgoing fragment");
  append = (word) => edits.append(3, word)(fragment);
  const firstReply = await takeHeldReply();

  for (let round = 1; round <= 3; round += 1) {
    const heldReply = round === 1 ? firstReply : await takeHeldReply();
    const word = `synthetic late key ${round}`;
    appended.push(word);
    append(word);
    expect(
      __getOpenEpicRegistryForTests().heldArtifactBody(
        `epic-${name}`,
        rig.artifactId,
      ),
    ).not.toBeNull();
    heldReply.listener(heldReply.event);
    await vi.waitFor(() => expect(cancelCount).toBe(round));
    await rig.computerEdits(() => {}, 72 + round, "now");
    if (round === 3) injectorArmed = false;
  }

  const gapReply = await takeHeldReply();
  expect(replyCount).toBeGreaterThan(3);
  gapReply.listener(gapReply.event);
  await vi.waitFor(() => expect(cancelCount).toBe(4));
  const quietReply = await takeHeldReply();
  expect(injectorArmed).toBe(false);
  quietReply.listener(quietReply.event);
  await vi.waitFor(async () => {
    await rig.drive();
    if (!admissions.includes("commit"))
      throw new Error(
        `commit absent: admissions=${admissions.join(",")}; prepareResults=${prepareResults.join(",")}; replies=${replyCount}; cancels=${cancelCount}; heldReplies=${heldReplies.length}`,
      );
    expect(admissions).toContain("commit");
  });
  expect(
    admissions.filter((admission) => admission === "cancel").length,
  ).toBeGreaterThanOrEqual(3);
  expect(commitWhileArmed).toBe(false);
  expect(prepareRepliesAtCommit).toBe(replyCount);
  expect(appended).toHaveLength(3);
  const saved = rig.computerSaved();
  const shown = rig.snapshot().shown;
  expect(shown).toEqual(saved);
  const successor = __getOpenEpicRegistryForTests().peek(`epic-${name}`);
  assertTestFixture(successor, "expected the successor store");
  expect(
    successor.store.getState().artifactRooms.readOnlyByArtifactId?.[
      rig.artifactId
    ],
  ).not.toBe(true);
  expect(saved).toEqual([
    "synthetic local prefix",
    "synthetic anchor",
    "synthetic alpha-source",
    ["synthetic bravo-source", ...appended].join(" "),
  ]);
  const delivered = saved.join(" ");
  for (const word of [
    "synthetic local prefix",
    "synthetic alpha-source",
    ...appended,
  ]) {
    expect(delivered.split(word)).toHaveLength(2);
  }
  expect(
    __getOpenEpicRegistryForTests().heldArtifactBody(
      `epic-${name}`,
      rig.artifactId,
    ),
  ).toBeNull();
  expect(rig.snapshot().computerWrites).toBe(1);
  expect(rig.snapshot().unsynced).toBe(false);
});
