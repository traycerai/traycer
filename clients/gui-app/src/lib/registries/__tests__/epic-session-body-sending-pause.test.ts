import { describe, expect, it } from "vitest";
import {
  openWaitRig,
  useWaitRigHooks,
} from "@/lib/registries/test-support/epic-session-wait-rig";

describe("a pause in sending a session's document batches", () => {
  useWaitRigHooks();

  it("tells typing that is only queued from a batch that was sent", async () => {
    const rig = await openWaitRig({
      name: "sending-pause",
      documentCount: 1,
      openDocumentCount: 1,
      newOnPoolCount: 0,
      deletedOnComputerCount: 0,
      withUnchangedParagraph: false,
      statesPositions: { pool: true, computer: true },
      withoutPositionCount: 0,
    });
    const [{ artifactId }] = rig.documents;
    const { poolHandle } = rig;
    const delivery = () => poolHandle.readBodyDelivery?.(artifactId);

    const pause = poolHandle.pauseBodySending?.();
    rig.insert(artifactId, " queued");
    // The worker has not said yet that it starts no batch.
    expect(delivery()).toMatchObject({ owed: true, inFlight: true });
    await rig.flush();
    expect(await pause?.settled).toBe(true);
    expect(rig.poolTakes(artifactId)).toBe(0);
    expect(delivery()).toMatchObject({ owed: true, inFlight: false });

    pause?.resume();
    expect(delivery()).toMatchObject({ owed: true, inFlight: true });
    await rig.flush();
    expect(rig.poolTakes(artifactId)).toBe(1);

    // A batch that was sent before the pause stays in flight in it.
    const second = poolHandle.pauseBodySending?.();
    await rig.flush();
    expect(await second?.settled).toBe(true);
    expect(delivery()).toMatchObject({ owed: true, inFlight: true });
    await rig.poolAnswers(artifactId);
    expect(delivery()).toMatchObject({ owed: false, inFlight: false });
    second?.resume();
  });
});
