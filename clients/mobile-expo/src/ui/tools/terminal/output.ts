import { fromByteArray } from "react-native-quick-base64";
import type {
  TerminalDataWriter,
  TerminalWrite,
} from "@/stores/terminals/terminal-session-store";
import type { Command, Output } from "./page/protocol";

type Chunk = string | Uint8Array;
interface Batch {
  redraw: Output["redraw"];
  chunks: Chunk[];
  parsed: (() => void)[];
}

function join(chunks: readonly Chunk[]): Pick<Output, "encoding" | "data"> {
  const parts = chunks.filter((chunk) => chunk instanceof Uint8Array);
  if (parts.length === 0) return { encoding: "text", data: chunks.join("") };
  const bytes = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return { encoding: "base64", data: fromByteArray(bytes) };
}

export interface TerminalOutput {
  readonly writer: TerminalDataWriter;
  /** Sends what is waiting now instead of on the next frame. */
  flush: () => void;
  /** The page has parsed these. */
  parsed: (ids: readonly number[]) => void;
  clear: () => void;
}

/**
 * Passes host output to the page at most once per frame. Each chunk's
 * `onAckable` runs when the page has parsed it, and the host stops sending
 * until then, so a fast log cannot pile up here.
 */
export function createOutput(send: (command: Command) => void): TerminalOutput {
  let batches: Batch[] = [];
  let frame: number | null = null;
  let nextId = 0;
  const waiting = new Map<number, readonly (() => void)[]>();

  function flush() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    if (batches.length === 0) return;
    const output = batches.map((batch): Output => {
      const id = ++nextId;
      waiting.set(id, batch.parsed);
      return { id, redraw: batch.redraw, ...join(batch.chunks) };
    });
    batches = [];
    send({ type: "write", output });
  }
  function add(write: TerminalWrite) {
    const last = batches.at(-1);
    const binary = write.chunk instanceof Uint8Array;
    if (
      write.kind === "live" &&
      last &&
      last.chunks[0] instanceof Uint8Array === binary
    ) {
      last.chunks.push(write.chunk);
      last.parsed.push(write.onAckable);
      return;
    }
    batches.push({
      redraw:
        write.kind === "snapshot"
          ? { cols: write.cols, rows: write.rows }
          : null,
      chunks: [write.chunk],
      parsed: [write.onAckable],
    });
  }
  const writer: TerminalDataWriter = (write) => {
    // A redraw replaces everything still waiting.
    if (write.kind === "snapshot") {
      for (const batch of batches) batch.parsed.forEach((done) => done());
      batches = [];
    }
    add(write);
    frame ??= requestAnimationFrame(flush);
  };
  return {
    writer,
    flush,
    parsed(ids: readonly number[]) {
      for (const id of ids) {
        waiting.get(id)?.forEach((done) => done());
        waiting.delete(id);
      }
    },
    clear() {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      batches = [];
      waiting.clear();
    },
  };
}
