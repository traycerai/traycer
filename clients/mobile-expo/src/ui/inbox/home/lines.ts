import { replaceEqualDeep } from "@tanstack/react-query";
import {
  focusHostIds,
  focusPromptHostId,
  groupRowsByHost,
  isUnknownHostId,
  shouldGroupByHost,
  splitTaskGroupByHost,
  type FocusTaskGroupHostSlice,
} from "@/lib/home-focus/focus-host-groups";
import type {
  FocusBackgroundRow,
  FocusBrowserRow,
  FocusModel,
  FocusPromptRow,
} from "@/lib/home-focus/focus-model";
import {
  selectTaskGroupBody,
  selectTaskGroups,
  selectTaskSections,
  type FocusTaskGroupChat,
} from "@/lib/home-focus/focus-task-groups";

export interface ChildRows {
  readonly prompts: readonly FocusPromptRow[];
  readonly jobs: readonly FocusBackgroundRow[];
  readonly browsers: readonly FocusBrowserRow[];
}

/** How far a row is set in: under a task, or under a chat of it. */
export type Depth = 0 | 1 | 2;

export type HomeLine =
  | {
      readonly kind: "host";
      readonly key: string;
      readonly hostId: string;
      readonly count: number;
      readonly active: boolean;
      readonly degraded: boolean;
    }
  | {
      readonly kind: "task";
      readonly key: string;
      readonly slice: FocusTaskGroupHostSlice;
      /** Null when there is nothing under it to show. */
      readonly open: boolean | null;
    }
  | {
      readonly kind: "chat";
      readonly key: string;
      readonly taskId: string;
      readonly taskTitle: string | null;
      readonly chat: FocusTaskGroupChat;
    }
  | {
      readonly kind: "prompt";
      readonly key: string;
      readonly row: FocusPromptRow;
      readonly depth: Depth;
    }
  | {
      readonly kind: "job";
      readonly key: string;
      readonly row: FocusBackgroundRow;
      readonly depth: Depth;
    }
  | {
      readonly kind: "browser";
      readonly key: string;
      readonly row: FocusBrowserRow;
      readonly depth: Depth;
    };

export interface HomeSection {
  readonly key: "needsYou" | "running";
  readonly title: string;
  readonly count: number;
  readonly data: readonly HomeLine[];
}

export interface HomeLines {
  readonly sections: readonly HomeSection[];
  /** Every computer that lost part of its activity heads some rows here. */
  readonly degradedShown: boolean;
}

type Entry =
  | { readonly slice: FocusTaskGroupHostSlice }
  | { readonly prompt: FocusPromptRow };

/** The tasks that need the person, then the ones running, as list rows. */
export function homeLines(
  model: FocusModel,
  {
    activeHostId,
    hostOrder,
    opened,
  }: {
    readonly activeHostId: string | null;
    readonly hostOrder: readonly string[];
    /** The tasks unfolded, by the key of their row. */
    readonly opened: ReadonlySet<string>;
  },
): HomeLines {
  const byHost = shouldGroupByHost(focusHostIds(model, activeHostId));
  const split = { enabled: byHost, activeHostId };
  const { needsYou, running } = selectTaskSections(selectTaskGroups(model));
  const waiting = needsYou.flatMap((group) =>
    splitTaskGroupByHost(group, split),
  );
  const working = running.flatMap((group) =>
    splitTaskGroupByHost(group, split),
  );
  const placed = new Set(
    [...waiting, ...working].flatMap(({ group }) =>
      group.prompts.map(({ key }) => key),
    ),
  );
  const loose = model.prompts.filter(({ key }) => !placed.has(key));
  const degraded = new Set(model.coverage.degradedHosts.map((h) => h.hostId));
  const headed = new Set<string>();

  const section = (
    key: HomeSection["key"],
    title: string,
    entries: readonly Entry[],
  ): HomeSection => {
    const rows = (list: readonly Entry[]) =>
      list.flatMap((entry) =>
        "slice" in entry
          ? taskLines(entry.slice, opened)
          : childLines({ prompts: [entry.prompt], jobs: [], browsers: [] }, 0),
      );
    const data = byHost
      ? groupRowsByHost(
          entries,
          (entry) =>
            "slice" in entry
              ? entry.slice.hostId
              : focusPromptHostId(entry.prompt),
          { activeHostId, registryOrder: hostOrder },
        ).flatMap((group): readonly HomeLine[] => {
          headed.add(group.hostId);
          return [
            {
              kind: "host",
              key: `${key}:${group.hostId}`,
              hostId: group.hostId,
              count: group.rows.length,
              active: group.hostId === activeHostId,
              degraded: degraded.has(group.hostId),
            },
            ...rows(group.rows),
          ];
        })
      : rows(entries);
    return { key, title, count: entries.length, data };
  };

  const sections = [
    section("needsYou", "Needs you", [
      ...waiting.map((slice) => ({ slice })),
      ...loose.map((prompt) => ({ prompt })),
    ]),
    section(
      "running",
      "Running",
      working.map((slice) => ({ slice })),
    ),
  ].filter(({ count }) => count > 0);
  return {
    sections,
    degradedShown:
      degraded.size > 0 && [...degraded].every((hostId) => headed.has(hostId)),
  };
}

/** `next`, with each line that says what it said in `held` the same object. */
export function keepLines(held: HomeLines, next: HomeLines): HomeLines {
  const lines = new Map(
    held.sections.flatMap(({ data }) => data.map((line) => [line.key, line])),
  );
  return {
    ...next,
    sections: next.sections.map((section) => ({
      ...section,
      data: section.data.map((line) =>
        replaceEqualDeep(lines.get(line.key), line),
      ),
    })),
  };
}

function taskLines(
  slice: FocusTaskGroupHostSlice,
  opened: ReadonlySet<string>,
): readonly HomeLine[] {
  const { group, hostId } = slice;
  const key = JSON.stringify([group.epicId, hostId]);
  const body = selectTaskGroupBody(group);
  const holds =
    body.chats.length +
      body.prompts.length +
      body.jobs.length +
      body.browsers.length >
    0;
  const open = holds ? opened.has(key) : null;
  const task: HomeLine = { kind: "task", key, slice, open };
  if (open !== true) return [task];
  return [
    task,
    ...body.chats.flatMap((chat): readonly HomeLine[] => [
      {
        kind: "chat",
        key: `${key}:${chat.agent.agentId}`,
        taskId: group.epicId,
        taskTitle: group.taskTitle,
        chat,
      },
      ...childLines(chat, 2),
    ]),
    ...childLines(body, 1),
  ];
}

/** What asks first, then what runs, then what is open. */
function childLines(
  { prompts, jobs, browsers }: ChildRows,
  depth: Depth,
): readonly HomeLine[] {
  return [
    ...prompts.map((row): HomeLine => ({
      kind: "prompt",
      key: `prompt:${row.key}`,
      row,
      depth,
    })),
    ...jobs.map((row): HomeLine => ({
      kind: "job",
      key: `job:${row.key}`,
      row,
      depth,
    })),
    ...browsers.map((row): HomeLine => ({
      kind: "browser",
      key: `browser:${row.key}`,
      row,
      depth,
    })),
  ];
}

export function hostTitle(
  hostId: string,
  names: ReadonlyMap<string, string>,
): string {
  return isUnknownHostId(hostId)
    ? "Unknown computer"
    : (names.get(hostId) ?? "Another computer");
}
