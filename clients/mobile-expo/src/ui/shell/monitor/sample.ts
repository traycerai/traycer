import type { ResourceProcessSnapshotWireV15 } from "@traycer/protocol/host/resources/subscribe";
import type { GlobalResourceProjection } from "@/stores/resources/resources-registry";
import type { Chat, ComputerClient, Task } from "../../../client";

const MB = 1024 * 1024;
const hostId = "sample";
const sampledAt = 1;

function reading(cpuPercent: number, megabytes: number) {
  const bytes = megabytes * MB;
  return {
    cpuPercent,
    rssBytes: bytes,
    pssBytes: null,
    privateBytes: null,
  };
}
function process(
  pid: number,
  parentPid: number | null,
  rootPid: number,
  command: string,
  cpu: number,
  megabytes: number,
): ResourceProcessSnapshotWireV15 {
  return {
    pid,
    parentPid,
    rootPid,
    name: command.split(" ")[0],
    command,
    descriptor: null,
    ...reading(cpu, megabytes),
  };
}

export interface SampleReading {
  readonly reading: GlobalResourceProjection;
  readonly busy: readonly { task: Task; chats: readonly Chat[] }[];
}
/** A made-up reading over the sample's own tasks and chats. */
export async function sampleReading(
  computer: ComputerClient,
): Promise<SampleReading> {
  const tasks = (await computer.tasks()).slice(0, 3);
  const busy = await Promise.all(
    tasks.map(async (task) => ({
      task,
      chats: (await computer.chats(task.id)).slice(0, 2),
    })),
  );
  const entries = busy.map(({ task, chats }, at) => entryOf(task, chats, at));
  const made: GlobalResourceProjection = {
    hostId,
    sampledAt,
    app: {
      sampledAt,
      hostTotalMemoryBytes: 32 * 1024 * MB,
      hostCpuCount: 10,
      processCount: 1,
      process: process(200, null, 200, "traycer-host serve", 12, 310),
      ...reading(12, 310),
    },
    hostTree: { sampledAt, processCount: 23, ...reading(238, 4120) },
    other: {
      sampledAt,
      rootPids: [900],
      processCount: 2,
      processes: [
        process(900, null, 900, "/usr/local/bin/git fetch --all", 6, 48),
        process(901, 900, 900, "ssh git@example.com", 1, 12),
      ],
      ...reading(7, 60),
    },
    restricted: null,
    owners: entries.flatMap((entry) => entry.owners),
    entries,
  };
  return { reading: made, busy };
}

function entryOf(
  task: Task,
  chats: readonly Chat[],
  at: number,
): GlobalResourceProjection["entries"][number] {
  const owners = chats.map((chat, index) => {
    const pid = 1000 + at * 100 + index * 10;
    return {
      owner: {
        kind: "chat" as const,
        hostId,
        epicId: task.id,
        ownerId: chat.id,
      },
      sampledAt,
      rootPids: [pid],
      activeProcessName: index ? null : "bun",
      processCount: 3,
      harnessId: index ? "codex" : "claude",
      managedCommand: null,
      processes: [
        process(pid, null, pid, "agent --resume", 14 + index, 420 - at * 60),
        process(pid + 1, pid, pid, "bun run dev", 62 - at * 18, 380),
        process(pid + 2, pid + 1, pid, "node server.js", 9, 96),
      ],
      ...reading(85, 896),
    };
  });
  return {
    epicId: task.id,
    sampledAt,
    app: null,
    hostTree: null,
    other: null,
    restricted: null,
    owners,
    epic: null,
  };
}
