import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { COMMAND_CATALOG_COMPOSER_STALE_MS } from "@traycer/protocol/host/agent/gui/command-catalog-policy";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { sideChatSlashCommands } from "@/lib/chats/side-chat-command";
import { rankSlashCommands } from "@/lib/composer/slash-command-ranking";
import type { SlashCommand } from "@/lib/composer/types";
import { queryClient } from "@/lib/query-client";
import type { Answer, Remote } from "../../../live/directory/rpc";
import { ask } from "./ask";
import type { Trigger } from "./trigger";

export const START_ONLY =
  "This command is only allowed at the start of the message";

export interface CommandSource {
  readonly remote: Remote;
  readonly settings: ChatRunSettings;
  readonly roots: readonly string[];
  /** What a side chat here is called, or null where none can be started. */
  readonly sideChats: ChatTitleKind | null;
}

function question({ remote, settings, roots }: CommandSource) {
  const directories = [...new Set(roots.map((root) => root.trim()))].filter(
    (root) => root !== "",
  );
  return ask(
    remote,
    "agent.gui.listCommands",
    {
      harnessId: settings.harnessId,
      workingDirectory: directories[0] ?? null,
      workingDirectories: directories,
      profileId: settings.profileId ?? null,
    },
    COMMAND_CATALOG_COMPOSER_STALE_MS,
  );
}

function commandsOf(
  source: CommandSource,
  answer: Answer<"agent.gui.listCommands"> | undefined,
): readonly SlashCommand[] {
  const byName = new Map<string, SlashCommand>();
  const own =
    source.sideChats === null
      ? []
      : sideChatSlashCommands(source.settings.harnessId, source.sideChats);
  const offered = (answer?.commands ?? []).map((command): SlashCommand => ({
    ...command,
    source: "provider",
    preview: {
      kind: "text",
      primary: command.description,
      secondary: null,
      mono: false,
    },
  }));
  for (const command of [...own, ...offered]) {
    const name = command.name.toLowerCase();
    if (!byName.has(name)) byName.set(name, command);
  }
  return [...byName.values()].sort((left, right) =>
    left.name.localeCompare(right.name, undefined, {
      sensitivity: "base",
      numeric: true,
    }),
  );
}

/** Reads the list ahead of the first `/` and of the first send. */
export function loadCommands(source: CommandSource) {
  void queryClient.prefetchQuery(question(source));
}

/**
 * The commands by name, for the send to recognise one that was typed out.
 * Null until the list is here.
 */
export function knownCommands(
  source: CommandSource,
): ReadonlyMap<string, SlashCommand> | null {
  const answer = queryClient.getQueryData(question(source).queryKey);
  return answer === undefined
    ? null
    : new Map(
        commandsOf(source, answer).map((command) => [
          command.name.toLowerCase(),
          command,
        ]),
      );
}

export function useCommands(source: CommandSource, query: string) {
  const read = useQuery(question(source), queryClient);
  const { remote, settings, roots, sideChats } = source;
  const all = useMemo(
    () => commandsOf({ remote, settings, roots, sideChats }, read.data),
    [remote, settings, roots, sideChats, read.data],
  );
  const commands = useMemo(() => rankSlashCommands(all, query), [all, query]);
  return {
    commands,
    loading: read.isPending,
    failed: read.isError,
    retry: () => void read.refetch(),
  };
}

/** Whether the command can go where the person is typing it. */
export function commandAllowed(
  command: SlashCommand,
  trigger: Trigger,
): boolean {
  return trigger.leading || command.kind === "skill";
}

export function commandNode(
  command: SlashCommand,
  trigger: Trigger,
): JsonContent {
  const { path } = command.metadata;
  return {
    type: "slashCommand",
    attrs: {
      commandName: command.name,
      harnessId: command.harnessId,
      kind: command.kind,
      description: command.description,
      argumentHint: command.argumentHint,
      path: typeof path === "string" ? path : null,
      trigger: trigger.character,
    },
  };
}
