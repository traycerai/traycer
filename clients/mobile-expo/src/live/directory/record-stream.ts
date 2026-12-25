import {
  ChatRecordsStreamClient,
  type ChatRecordDelta,
} from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import type { RecordListRevision } from "@traycer/protocol/host/epic/record-list-revision";
import type { Remote } from "./rpc";
import { openLane } from "./lane";

export interface RecordFrame {
  readonly delta: ChatRecordDelta;
  readonly listRevision: RecordListRevision;
}

export interface RecordReader {
  /** The frames of one turn, in stream order. */
  frames(frames: readonly RecordFrame[]): void;
  /** The stream opened again after a drop, so frames may have been missed. */
  resumed(): void;
}

interface RecordStream {
  read(taskId: string, reader: RecordReader): () => void;
  /** As `read`, for every task at once, closed ones included. */
  readAll(reader: RecordReader): () => void;
}

const streams = new WeakMap<Remote, RecordStream>();

/**
 * The computer's one `host.chatRecords.subscribe`, which covers every task it
 * has open. It runs while any task is being read.
 */
export function recordStream(remote: Remote): RecordStream {
  const held = streams.get(remote);
  if (held !== undefined) return held;
  const readers = new Map<string, Set<RecordReader>>();
  const everywhere = new Set<RecordReader>();
  let stop: (() => void) | null = null;
  let arrived: RecordFrame[] = [];

  function deliver(): void {
    const frames = arrived;
    arrived = [];
    const byTask = new Map<string, RecordFrame[]>();
    for (const frame of frames) {
      const batch = byTask.get(frame.delta.epicId);
      if (batch === undefined) byTask.set(frame.delta.epicId, [frame]);
      else batch.push(frame);
    }
    for (const [taskId, batch] of byTask)
      for (const reader of [...(readers.get(taskId) ?? [])])
        reader.frames(batch);
    for (const reader of [...everywhere]) reader.frames(frames);
  }

  function start(): () => void {
    let opened = false;
    const close = openLane(
      remote,
      (lane) =>
        new ChatRecordsStreamClient({
          wsStreamClient: remote.streamClient,
          callbacks: {
            onDelta(delta, listRevision) {
              if (!lane.current()) return;
              lane.received();
              if (everywhere.size === 0 && !readers.has(delta.epicId)) return;
              if (arrived.push({ delta, listRevision }) === 1)
                setTimeout(deliver, 0);
            },
            onConnectionStatus: lane.status,
          },
        }),
      (status) => {
        if (status !== "open") return;
        if (opened)
          for (const group of [...readers.values(), everywhere])
            for (const reader of [...group]) reader.resumed();
        opened = true;
      },
    );
    return () => {
      close();
      arrived = [];
    };
  }

  function release(): void {
    if (readers.size > 0 || everywhere.size > 0) return;
    const end = stop;
    stop = null;
    end?.();
  }

  const stream: RecordStream = {
    readAll(reader) {
      const entry: RecordReader = { ...reader };
      everywhere.add(entry);
      stop ??= start();
      return () => {
        if (everywhere.delete(entry)) release();
      };
    },
    read(taskId, reader) {
      const group = readers.get(taskId) ?? new Set<RecordReader>();
      readers.set(taskId, group);
      group.add(reader);
      stop ??= start();
      return () => {
        if (!group.delete(reader)) return;
        if (group.size === 0) readers.delete(taskId);
        release();
      };
    },
  };
  streams.set(remote, stream);
  return stream;
}
