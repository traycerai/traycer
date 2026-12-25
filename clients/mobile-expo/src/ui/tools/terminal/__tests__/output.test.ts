import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createOutput } from "../output";
import type { Command } from "../page/protocol";

vi.mock("react-native-quick-base64", () => ({
  fromByteArray: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"),
}));

const frames = new Map<number, () => void>();
let lastFrame = 0;
function nextFrame() {
  const due = [...frames.values()];
  frames.clear();
  for (const run of due) run();
}

beforeEach(() => {
  frames.clear();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
    frames.set(++lastFrame, run);
    return lastFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});
afterEach(() => vi.unstubAllGlobals());

function setup() {
  const send = vi.fn<(command: Command) => void>();
  const output = createOutput(send);
  const live = (chunk: string | Uint8Array) => {
    const onAckable = vi.fn();
    output.writer({ kind: "live", chunk, onAckable });
    return onAckable;
  };
  return { send, output, live };
}

it("sends one message for all the writes of a frame", () => {
  const { send, live } = setup();
  live("a");
  live("b");
  expect(send).not.toHaveBeenCalled();
  nextFrame();
  expect(send.mock.calls).toEqual([
    [
      {
        type: "write",
        output: [
          {
            id: expect.any(Number),
            redraw: null,
            encoding: "text",
            data: "ab",
          },
        ],
      },
    ],
  ]);
});

it("keeps text and bytes apart and in order", () => {
  const { send, live } = setup();
  live("a");
  live(Uint8Array.of(1, 2));
  live(Uint8Array.of(3));
  live("b");
  nextFrame();
  expect(send.mock.calls[0][0]).toMatchObject({
    output: [
      { encoding: "text", data: "a" },
      { encoding: "base64", data: "AQID" },
      { encoding: "text", data: "b" },
    ],
  });
});

it("drops what waited before a redraw but still lets the host send more", () => {
  const { send, output, live } = setup();
  const dropped = [live("old"), live(Uint8Array.of(1))];
  output.writer({
    kind: "snapshot",
    chunk: "screen",
    cols: 40,
    rows: 10,
    onAckable: vi.fn(),
  });
  for (const done of dropped) expect(done).toHaveBeenCalledTimes(1);
  nextFrame();
  expect(send.mock.calls[0][0]).toMatchObject({
    output: [{ redraw: { cols: 40, rows: 10 }, data: "screen" }],
  });
});

it("acknowledges each chunk once, when the page has parsed it", () => {
  const { send, output, live } = setup();
  const chunks = [live("a"), live("b")];
  nextFrame();
  for (const done of chunks) expect(done).not.toHaveBeenCalled();
  const command = send.mock.calls[0][0];
  if (command.type !== "write") throw new Error("Nothing written");
  const ids = command.output.map((item) => item.id);
  output.parsed(ids);
  output.parsed(ids);
  for (const done of chunks) expect(done).toHaveBeenCalledTimes(1);
});

it("flushes at once and does not send again on the frame", () => {
  const { send, output, live } = setup();
  live("a");
  output.flush();
  expect(send).toHaveBeenCalledTimes(1);
  expect(frames.size).toBe(0);
  live("b");
  nextFrame();
  expect(send.mock.calls[1][0]).toMatchObject({ output: [{ data: "b" }] });
});

it("sends nothing that was waiting when cleared", () => {
  const { send, output, live } = setup();
  live("a");
  output.clear();
  nextFrame();
  output.flush();
  expect(send).not.toHaveBeenCalled();
});
