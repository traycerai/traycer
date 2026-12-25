import type { SFSymbol } from "expo-symbols";
import type {
  OtherResourceSnapshotWireV15,
  OwnerResourceSnapshotWireV15,
  ResourceOwnerKindWireV14,
  ResourceProcessSnapshotWireV15,
} from "@traycer/protocol/host/resources/subscribe";
import { agentProviderLabel, knownHarnessId } from "@/lib/chat/sender-display";
import {
  MANAGED_COMMAND_NOUN,
  managedCommandTitle,
} from "@/lib/managed-commands/managed-command-copy";
import {
  formatCpuPercent,
  formatMemoryBytes,
  formatProcessCount,
} from "@/lib/resources/format-resource-usage";
import { hostCpuSharePercent } from "@/lib/resources/headline-resource-summary";
import {
  resourceMemoryBytes,
  selectResourceMemoryMetric,
  sumCompleteMemoryBytes,
  UNAVAILABLE_DASH,
  type ResourceMemoryMetric,
} from "@/lib/resources/memory-metric";
import { terminalSessionTitle } from "@/lib/terminals/terminal-title";
import type { ResourceSortOption } from "@/stores/resources/resource-monitor-store";
import type { GlobalResourceProjection } from "@/stores/resources/resources-registry";

type Owner = OwnerResourceSnapshotWireV15;
type Process = ResourceProcessSnapshotWireV15;

/** What ending a row does. Only a bare process is killed: see `ownerTarget`. */
export type Target =
  | { kind: "kill"; hostId: string; pids: readonly number[] }
  | { kind: "shell"; hostId: string; taskId: string; commandId: string }
  | { kind: "terminal"; hostId: string; sessionId: string };

/** Where a tap on a row leads. */
export type Place =
  | { kind: "chat"; taskId: string; chatId: string }
  | { kind: "terminals"; taskId: string }
  | {
      kind: "shell";
      taskId: string;
      chatId: string;
      commandId: string;
      hostId: string;
    };

/** What the computer's own reading leaves out. */
export interface Names {
  /** The titles of the person's tasks. */
  readonly tasks: ReadonlyMap<string, string>;
  /** Chat titles by `chatKey`. */
  readonly chats: ReadonlyMap<string, string>;
}
export function chatKey(taskId: string, chatId: string) {
  return `${taskId}/${chatId}`;
}

export type Fold = "none" | "closed" | "open" | "held";

export interface Line {
  readonly key: string;
  readonly depth: number;
  readonly process: boolean;
  readonly title: string;
  readonly subtitle: string | null;
  readonly provider: string | null;
  readonly symbol: SFSymbol | null;
  /** Null where the row has no numbers of its own. */
  readonly cpu: string | null;
  readonly memory: string | null;
  /** `held` is open because a search found something inside. */
  readonly fold: Fold;
  /** Whether Select All takes the row, which it does not inside another. */
  readonly whole: boolean;
  readonly target: Target | null;
  readonly place: Place | null;
}
export interface Part {
  readonly key: string;
  readonly title: string;
  readonly note: string | null;
  readonly cpu: string | null;
  readonly memory: string | null;
  readonly fold: Fold;
  readonly data: readonly Line[];
}

interface Use {
  readonly cpu: number;
  readonly memory: number | null;
}
interface Node extends Pick<
  Line,
  "key" | "process" | "subtitle" | "provider" | "symbol" | "target" | "place"
> {
  readonly title: string;
  readonly closedTitle: string;
  /** Lower-case words a search looks in. */
  readonly words: string;
  /** Without what is under it. Null when it has no process of its own. */
  readonly self: Use | null;
  readonly tree: Use;
  readonly children: readonly Node[];
}

export const OTHER = "other";

/** The monitor's rows, only those on screen, as the reference orders them. */
export function monitorParts({
  reading,
  hostId,
  names,
  sort,
  search,
  open,
}: {
  reading: GlobalResourceProjection;
  /** The computer the reading is from. */
  hostId: string;
  names: Names;
  sort: ResourceSortOption;
  search: string;
  /** Keys of the rows the person opened. */
  open: ReadonlySet<string>;
}): readonly Part[] {
  const metric = selectResourceMemoryMetric(reading, false);
  const show = (use: Use) => ({
    cpu: cpuText(hostCpuSharePercent(use.cpu, reading.app)),
    memory: memoryText(use.memory),
  });
  const wanted = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (words: string) => wanted.every((word) => words.includes(word));
  const found = (node: Node, above: string): boolean => {
    const words = `${above} ${node.words}`;
    return hit(words) || node.children.some((child) => found(child, words));
  };
  const lay = (
    nodes: readonly Node[],
    depth: number,
    whole: boolean,
    above: string,
    lines: Line[],
  ) => {
    for (const node of nodes) {
      const words = `${above} ${node.words}`;
      const own = hit(words);
      const children = own
        ? node.children
        : node.children.filter((child) => found(child, words));
      if (!own && !children.length) continue;
      const fold: Fold = !children.length
        ? "none"
        : !own
          ? "held"
          : open.has(node.key)
            ? "open"
            : "closed";
      const opened = fold === "open" || fold === "held";
      const use = opened ? node.self : node.tree;
      lines.push({
        key: node.key,
        depth,
        process: node.process,
        title: opened ? node.title : node.closedTitle,
        subtitle: node.subtitle,
        provider: node.provider,
        symbol: node.symbol,
        ...(use ? show(use) : { cpu: null, memory: null }),
        fold,
        whole: whole || !node.process,
        target: node.target,
        place: node.place,
      });
      if (opened) lay(children, depth + 1, false, words, lines);
    }
    return lines;
  };

  const parts: Part[] = [];
  const { app, other, restricted } = reading;
  if (app) {
    const process = app.process
      ? [processNode(app.process, [], metric, "host/")]
      : [];
    const data = lay(process, 0, false, "traycer host", []);
    if (data.length || hit("traycer host"))
      parts.push({
        key: "host",
        title: "Traycer Host",
        note: null,
        ...show({
          cpu: app.cpuPercent,
          memory: resourceMemoryBytes(app, metric),
        }),
        fold: "none",
        data,
      });
  }

  const listed = [...names.tasks.keys()];
  const order = new Map(listed.map((id, at) => [id, at]));
  const orderOf = (id: string) => order.get(id) ?? listed.length;
  const tasks = reading.entries
    .filter((entry) => entry.owners.length > 0)
    .map((entry) => {
      const nodes = taskNodes(entry.owners, names, metric, sort);
      return {
        id: entry.epicId,
        title: names.tasks.get(entry.epicId) || "Task",
        nodes,
        tree: total(nodes.map((node) => node.tree)),
      };
    });
  tasks.sort((a, b) =>
    sort === "tab" ? orderOf(a.id) - orderOf(b.id) : compare(sort, a, b),
  );
  for (const { id, title, nodes, tree } of tasks) {
    const data = lay(nodes, 0, false, `${title} ${id}`.toLowerCase(), []);
    if (data.length)
      parts.push({
        key: id,
        title,
        note: null,
        ...show(tree),
        fold: "none",
        data,
      });
  }
  if (!tasks.length && !wanted.length)
    parts.push({
      key: "none",
      title: "Tasks",
      note: "Nothing is running in your tasks.",
      cpu: null,
      memory: null,
      fold: "none",
      data: [],
    });

  if (other) {
    const nodes = otherNodes(other, hostId, metric, sort);
    const own = hit("other");
    const inside = lay(nodes, 0, true, "other", []);
    if (own || inside.length) {
      const fold = !nodes.length
        ? "none"
        : !own
          ? "held"
          : open.has(OTHER)
            ? "open"
            : "closed";
      parts.push({
        key: OTHER,
        title: "Other",
        note: null,
        ...show(
          nodes.length
            ? total(nodes.map((node) => node.tree))
            : {
                cpu: other.cpuPercent,
                memory: resourceMemoryBytes(other, metric),
              },
        ),
        fold,
        data: fold === "open" || fold === "held" ? inside : [],
      });
    }
  }
  if (restricted && hit("restricted"))
    parts.push({
      key: "restricted",
      title: "Restricted",
      note: counted(restricted.processCount, "process", "processes"),
      ...show({
        cpu: restricted.cpuPercent,
        memory: resourceMemoryBytes(restricted, metric),
      }),
      fold: "none",
      data: [],
    });
  return parts;
}

function taskNodes(
  owners: readonly Owner[],
  names: Names,
  metric: ResourceMemoryMetric,
  sort: ResourceSortOption,
): readonly Node[] {
  const shells = new Map<string, Node[]>();
  const agents = new Map<string, Owner | null>();
  const loose: Node[] = [];
  for (const owner of owners)
    if (isAgent(owner.owner.kind)) agents.set(owner.owner.ownerId, owner);
  for (const owner of owners) {
    const { kind, epicId } = owner.owner;
    if (isAgent(kind)) continue;
    const node = ownerNode(owner, [], names, metric, sort);
    const maker = owner.managedCommand?.createdByAgentId ?? "";
    if (
      kind !== "managed-command" ||
      !(agents.has(maker) || names.chats.has(chatKey(epicId, maker)))
    ) {
      loose.push(node);
      continue;
    }
    if (!agents.has(maker)) agents.set(maker, null);
    shells.set(maker, [...(shells.get(maker) ?? []), node]);
  }
  const taskId = owners[0].owner.epicId;
  const nodes = [...agents].map(([id, owner]) => {
    const under = sorted(shells.get(id) ?? [], sort);
    return owner
      ? ownerNode(owner, under, names, metric, sort)
      : restingAgent(taskId, id, under, names);
  });
  return sorted([...nodes, ...loose], sort);
}

/** An agent that isn't running while shells it started still are. */
function restingAgent(
  taskId: string,
  chatId: string,
  shells: readonly Node[],
  names: Names,
): Node {
  const title = names.chats.get(chatKey(taskId, chatId)) ?? "";
  return {
    key: `${taskId}/chat/${chatId}`,
    process: false,
    title,
    closedTitle: title,
    subtitle: kindName("chat"),
    provider: null,
    symbol: "bubble.left.and.bubble.right",
    words: `${title} ${kindName("chat")} ${chatId}`.toLowerCase(),
    self: null,
    tree: total(shells.map((node) => node.tree)),
    children: shells,
    target: null,
    place: { kind: "chat", taskId, chatId },
  };
}

function ownerNode(
  owner: Owner,
  shells: readonly Node[],
  names: Names,
  metric: ResourceMemoryMetric,
  sort: ResourceSortOption,
): Node {
  const { kind, epicId: taskId, ownerId, hostId } = owner.owner;
  const key = `${taskId}/${kind}/${ownerId}`;
  const roots = processNodes(owner.processes, metric, sort, `${key}/`);
  const whole: Use = {
    cpu: owner.cpuPercent,
    memory: resourceMemoryBytes(owner, metric),
  };
  const own = roots.length ? total(roots.map((root) => root.tree)) : whole;
  const chat = names.chats.get(chatKey(taskId, ownerId));
  const title =
    kind === "chat"
      ? (chat ?? "Untitled agent")
      : kind === "managed-command"
        ? owner.managedCommand
          ? managedCommandTitle(owner.managedCommand)
          : MANAGED_COMMAND_NOUN
        : kind === "terminal"
          ? terminalSessionTitle({
              title: null,
              activeProcessName: owner.activeProcessName,
              currentCwd: null,
              taskHome: null,
            })
          : (chat ?? kindName(kind));
  const provider = providerOf(owner.harnessId);
  const subtitle = subtitleOf(owner, provider);
  // The first process stands behind the owner's own row, so a search for its
  // command finds that row.
  const words = [title, kindName(kind), subtitle, ownerId, hostId]
    .concat(roots.map((root) => root.words))
    .join(" ")
    .toLowerCase();
  return {
    key,
    process: false,
    title,
    closedTitle: title,
    subtitle,
    provider,
    symbol: provider
      ? null
      : kind === "managed-command"
        ? owner.managedCommand?.monitoring
          ? "eye"
          : "apple.terminal"
        : kind === "terminal"
          ? "terminal"
          : "cpu",
    words,
    self: roots.length ? total(roots.map((root) => root.self)) : whole,
    tree: shells.length
      ? total([own, ...shells.map((node) => node.tree)])
      : own,
    children: [
      ...shells,
      ...roots.flatMap((root) => killable(root.children, hostId)),
    ],
    target: ownerTarget(owner),
    place: placeOf(owner, names),
  };
}

/**
 * A shell and a terminal are stopped through what runs them, which records
 * that a person did it. Killing their processes instead would read as a crash
 * to the agents waiting on them.
 */
function ownerTarget({
  owner,
  managedCommand,
  rootPids,
}: Owner): Target | null {
  const { hostId } = owner;
  if (managedCommand)
    return {
      kind: "shell",
      hostId,
      taskId: owner.epicId,
      commandId: managedCommand.commandId,
    };
  if (!rootPids.length) return null;
  return owner.kind === "terminal" || owner.kind === "terminal-agent"
    ? { kind: "terminal", hostId, sessionId: owner.ownerId }
    : { kind: "kill", hostId, pids: rootPids };
}

function placeOf({ owner, managedCommand }: Owner, names: Names): Place | null {
  const { kind, epicId: taskId, ownerId, hostId } = owner;
  if (kind === "chat")
    return names.chats.has(chatKey(taskId, ownerId))
      ? { kind: "chat", taskId, chatId: ownerId }
      : null;
  // A terminal of the start page names no task.
  if (kind === "terminal")
    return names.tasks.has(taskId) ? { kind: "terminals", taskId } : null;
  if (kind === "managed-command")
    return {
      kind: "shell",
      taskId,
      chatId: managedCommand?.createdByAgentId ?? "",
      commandId: ownerId,
      hostId,
    };
  return null;
}

function otherNodes(
  other: OtherResourceSnapshotWireV15,
  hostId: string,
  metric: ResourceMemoryMetric,
  sort: ResourceSortOption,
): readonly Node[] {
  const nodes = processNodes(other.processes, metric, sort, `${OTHER}/`);
  return killable(nodes, hostId).map((node, at) => ({
    ...node,
    closedTitle: withCount(nodes[at].file, nodes[at].children),
  }));
}

function killable(
  nodes: readonly ProcessNode[],
  hostId: string,
): readonly Node[] {
  return nodes.map((node) => ({
    ...node,
    children: killable(node.children, hostId),
    target: { kind: "kill", hostId, pids: [node.pid] },
  }));
}

interface ProcessNode extends Node {
  readonly pid: number;
  /** The program's file name, without the path before it. */
  readonly file: string;
  readonly self: Use;
  readonly children: readonly ProcessNode[];
}

function processNodes(
  processes: readonly Process[],
  metric: ResourceMemoryMetric,
  sort: ResourceSortOption,
  prefix: string,
): readonly ProcessNode[] {
  const listed = new Set(processes.map((process) => process.pid));
  const under = new Map<number, Process[]>();
  const roots: Process[] = [];
  for (const process of processes) {
    const { parentPid } = process;
    // An owner can hold a second root that runs under its first, so only a
    // missing parent makes a root.
    if (parentPid === null || !listed.has(parentPid)) roots.push(process);
    else under.set(parentPid, [...(under.get(parentPid) ?? []), process]);
  }
  const build = (process: Process, above: ReadonlySet<number>): ProcessNode => {
    const path = new Set(above).add(process.pid);
    const children = (under.get(process.pid) ?? [])
      .filter((child) => !path.has(child.pid))
      .map((child) => build(child, path));
    return processNode(process, sorted(children, sort), metric, prefix);
  };
  return sorted(
    (roots.length ? roots : processes).map((root) => build(root, new Set())),
    sort,
  );
}

function processNode(
  process: Process,
  children: readonly ProcessNode[],
  metric: ResourceMemoryMetric,
  prefix: string,
): ProcessNode {
  const title = processTitle(process);
  const self = {
    cpu: process.cpuPercent,
    memory: resourceMemoryBytes(process, metric),
  };
  return {
    key: `${prefix}${process.rootPid}:${process.pid}`,
    pid: process.pid,
    file: fileName(process, title),
    process: true,
    title,
    closedTitle: withCount(title, children),
    subtitle: null,
    provider: null,
    symbol: null,
    words: [
      title,
      process.name,
      process.command,
      process.pid,
      process.parentPid,
      process.rootPid,
    ]
      .join(" ")
      .toLowerCase(),
    self,
    tree: total([self, ...children.map((child) => child.tree)]),
    children,
    target: null,
    place: null,
  };
}

function processTitle({ descriptor, command, name, pid }: Process) {
  if (!descriptor) return command?.trim() ? command : `${name} (${pid})`;
  const { role, runtime } = descriptor;
  const browser = runtime === "sessions" ? "Browser" : "Browser REPL";
  if (role === "browser")
    return runtime === "sessions" ? "Browser sessions" : browser;
  const word =
    role === "renderer" ? "page" : role === "gpu" ? role.toUpperCase() : role;
  return `${browser} ${word}`;
}
function fileName({ descriptor, name }: Process, title: string) {
  if (descriptor) return title;
  const source = name || title;
  return source.split("/").at(-1) || source;
}
function withCount(title: string, children: readonly Node[]) {
  const count = (nodes: readonly Node[]): number =>
    nodes.reduce((sum, node) => sum + 1 + count(node.children), 0);
  return children.length
    ? `${title} (${counted(count(children), "sub-process", "sub-processes")})`
    : title;
}
function counted(count: number, one: string, many: string) {
  return `${formatProcessCount(count)} ${count === 1 ? one : many}`;
}

function isAgent(kind: ResourceOwnerKindWireV14) {
  return kind === "chat" || kind === "terminal-agent";
}
function kindName(kind: ResourceOwnerKindWireV14) {
  if (kind === "terminal") return "Terminal";
  if (kind === "terminal-agent") return "Agent (Terminal)";
  return kind === "managed-command" ? MANAGED_COMMAND_NOUN : "Agent (messages)";
}
function providerOf(harnessId: string | null) {
  if (harnessId === null) return null;
  return knownHarnessId(harnessId === "claude-code" ? "claude" : harnessId);
}
function subtitleOf(
  { owner, activeProcessName }: Owner,
  provider: string | null,
) {
  if (owner.kind === "managed-command")
    return activeProcessName ?? MANAGED_COMMAND_NOUN;
  const base = provider ? agentProviderLabel(provider) : kindName(owner.kind);
  return activeProcessName ? `${base} · ${activeProcessName}` : base;
}

function total(uses: readonly Use[]): Use {
  return {
    cpu: uses.reduce((sum, use) => sum + use.cpu, 0),
    memory: sumCompleteMemoryBytes(uses.map((use) => use.memory)),
  };
}
function compare(
  sort: "memory" | "cpu" | "name",
  a: { title: string; tree: Use },
  b: { title: string; tree: Use },
) {
  if (sort === "name") return a.title.localeCompare(b.title);
  if (sort === "cpu") return b.tree.cpu - a.tree.cpu;
  // An unknown reading goes last.
  return (b.tree.memory ?? -1) - (a.tree.memory ?? -1);
}
function sorted<Item extends Node>(
  nodes: readonly Item[],
  sort: ResourceSortOption,
): readonly Item[] {
  return sort === "tab"
    ? nodes
    : [...nodes].sort((a, b) => compare(sort, a, b));
}

export function cpuText(share: number | null) {
  return share === null ? UNAVAILABLE_DASH : formatCpuPercent(share);
}
export function memoryText(bytes: number | null) {
  return bytes === null ? UNAVAILABLE_DASH : formatMemoryBytes(bytes);
}
