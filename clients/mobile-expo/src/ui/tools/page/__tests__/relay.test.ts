import { FakeStreamSession } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StreamRelay } from "../relay";
import type { SharedCommand } from "../types";

vi.mock("react-native-quick-base64", () => ({
  fromByteArray: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
}));

function setup() {
  const session = new FakeStreamSession();
  const close = vi.spyOn(session, "close");
  const sent: SharedCommand[] = [];
  const relay = new StreamRelay<null>(
    { open: () => session, paces: (frame) => frame.kind === "picture" },
    (command) => sent.push(command),
  );
  relay.open(1, null);
  const emit = (kind: string, n: number) =>
    session.emit({ kind, n, hasBinaryPayload: false }, null);
  const log = () =>
    sent.map((command) =>
      command.type === "streamFrame"
        ? `${command.frame.kind}:${String(command.frame.n)}`
        : command.type,
    );
  return { relay, session, close, emit, log };
}

describe("StreamRelay", () => {
  let held: ReturnType<typeof setup>;
  beforeEach(() => {
    held = setup();
  });

  it("keeps only the newest paced frame until the page takes the last one", () => {
    const { relay, emit, log } = held;
    emit("picture", 1);
    emit("picture", 2);
    emit("picture", 3);
    expect(log()).toEqual(["picture:1"]);
    relay.taken(1);
    expect(log()).toEqual(["picture:1", "picture:3"]);
    emit("picture", 4);
    expect(log()).toEqual(["picture:1", "picture:3"]);
  });

  it("sends an unpaced frame at once, after the held picture", () => {
    const { emit, log } = held;
    emit("picture", 1);
    emit("picture", 2);
    emit("cursor", 3);
    expect(log()).toEqual(["picture:1", "picture:2", "cursor:3"]);
  });

  it("sends the held picture ahead of a status change", () => {
    const { session, emit, log } = held;
    emit("picture", 1);
    emit("picture", 2);
    session.emitStatus("reconnecting");
    expect(log()).toEqual(["picture:1", "picture:2", "streamStatus"]);
  });

  it("sends nothing after close and closes the session once", () => {
    const { relay, session, close, emit, log } = held;
    relay.close(1);
    relay.closeAll();
    emit("cursor", 1);
    session.emitStatus("closed");
    expect(log()).toEqual([]);
    expect(close).toHaveBeenCalledTimes(1);
  });
});
