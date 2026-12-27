import { vi } from "vitest";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";

export function pinFrameCount(
  lane: FakeEpicIndexLane,
  artifactId: string,
): number {
  return lane.session.sentFrames.filter(
    (frame) =>
      frame.kind === "pin" &&
      frame.pins.some((pin) => pin.artifactId === artifactId),
  ).length;
}

/** Wait for the client to send a pin, independently of the server's reply. */
export function waitForPinFrame(
  lane: FakeEpicIndexLane,
  artifactId: string,
  count: number,
): Promise<void> {
  if (pinFrameCount(lane, artifactId) >= count) return Promise.resolve();
  const session = lane.session;
  const send = session.sendClientFrame.bind(session);
  return new Promise((resolve) => {
    const observed = vi
      .spyOn(session, "sendClientFrame")
      .mockImplementation((frame, bytes) => {
        send(frame, bytes);
        if (pinFrameCount(lane, artifactId) < count) return;
        observed.mockRestore();
        resolve();
      });
  });
}
