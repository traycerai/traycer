import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import {
  edits,
  openReleaseRig,
  paragraphBodyDoc,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { assertTestFixture } from "@/lib/registries/test-support/epic-session-pool-test-support";

let restore: (() => void) | null = null;

beforeEach(() => {
  restore = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  restore?.();
  restore = null;
});

it.each(["after ACK", "during parked prepare"] as const)(
  "places the peer update %s relative to the held write",
  async (timing) => {
    const rig = await openReleaseRig({
      name: `alpha-arrival-${timing === "after ACK" ? "acked" : "prepare"}`,
      paragraphs: ["Alpha", "Bravo", "Closing"],
      minors: { pool: 5, computer: 5 },
      staysOnComputer: false,
    });
    await rig.type(edits.append(2, "confirmed"));
    await rig.poolAnswers(72, undefined);
    rig.typeWithoutSending(edits.append(0, "local"));
    await rig.poolLeaves();

    const gate: { release: (() => void) | null; observed: boolean } = {
      release: null,
      observed: false,
    };
    await rig.computerSeeds({
      paragraphs: ["Alpha", "Bravo", "Closing confirmed"],
      position: timing === "after ACK" ? 73 : 71,
      ...(timing === "during parked prepare"
        ? {
            makeBody: (artifactId, paragraphs, clientId) => {
              const worker = rig.transportSpy.workers[2];
              assertTestFixture(worker, "expected successor worker");
              gate.release = worker.holdMainFramesFrom((message) => {
                if (
                  !isMainToWorkerFrame(message) ||
                  message.frame !== "call" ||
                  message.call.kind !== "body/accept-carry" ||
                  message.call.request.admission !== "prepare"
                )
                  return false;
                gate.observed = true;
                return true;
              });
              return paragraphBodyDoc(artifactId, paragraphs, clientId);
            },
          }
        : {}),
    });

    if (timing === "after ACK") {
      await rig.reaches({
        text: ["Alpha local", "Bravo", "Closing confirmed"],
        order: "exact",
      });
      expect(rig.snapshot()).toMatchObject({
        computer: ["Alpha local", "Bravo", "Closing confirmed"],
        held: null,
        unsynced: false,
        computerWrites: 1,
      });
    } else {
      await waitFor(async () => {
        await rig.drive();
        expect(gate.observed).toBe(true);
      });
      expect(rig.snapshot()).toMatchObject({
        computer: ["Alpha", "Bravo", "Closing confirmed"],
        computerWrites: 0,
      });
    }

    await rig.computerEdits(
      (fragment) => {
        edits.replace(0, "Alpha", "Alpha peer")(fragment);
        edits.replace(1, "Bravo", "Bravo peer")(fragment);
      },
      timing === "after ACK" ? 74 : 73,
      "now",
    );
    gate.release?.();

    const expected =
      timing === "after ACK"
        ? ["Alpha peer local", "Bravo peer", "Closing confirmed"]
        : ["Alpha peer", "Alpha local", "Bravo peer", "Closing confirmed"];
    await rig.reaches({ text: expected, order: "exact" });
    expect(rig.snapshot().computerWrites).toBe(1);
  },
  20_000,
);
