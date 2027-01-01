import { useRef } from "react";
import { toast } from "sonner";
import type {
  CommandStart,
  CustomConnectorDefinition,
} from "@traycer/protocol/environment/custom-connector-form-body";
import type { EnvironmentConfigurationWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  sameMcpServerSwitches,
  type ConfigurationConnectorServer,
  type McpServerSwitches,
} from "@traycer-clients/shared/environment/configuration-settings";
import {
  useCustomConnectorSave,
  type CustomConnectorSubmission,
} from "@/hooks/environment/team/use-custom-connector";
import {
  REMOVE_FAILED,
  SAVE_FAILED,
  useConfigurationMcpServersQuery,
  useSeenMcpServerRemove,
} from "@/hooks/environment/team/use-mcp-servers";
import { useCloudSavePress } from "@/hooks/environment/use-environment-cloud";
import { useCanEditConfigurationNow } from "./configuration-source";
import { useCommandStart } from "./use-command-start";

/** As long as a computer waits for a command to list its tools. */
const START_LIMIT_MS = 60_000;

interface SavedCommand {
  readonly serverId: string;
  readonly definition: CustomConnectorDefinition;
}

/** A command the form saves, until a computer has started it. */
export interface CommandTrial {
  /** `pressedAt`: when Add was pressed, from which a start may take a minute. */
  readonly start: (
    command: SavedCommand,
    pressedAt: number,
  ) => Promise<{
    readonly start:
      | CommandStart
      | { readonly kind: "failed" }
      | { readonly kind: "cancelled" };
    /** The other computer that gave this answer, as a line starts with it. */
    readonly from: string;
  }>;
  /** The connector as the last start found it, for a save that corrects it. */
  readonly version: () => ConfigurationConnectorServer | null;
  /** A later save took the command's place, so there is nothing to take back. */
  readonly replaced: () => void;
  /** The form goes on with another connector. */
  readonly startOver: () => void;
  /** The person closed the form: a command that did not start is taken back. */
  readonly cancel: () => void;
}

type Runs = Pick<CustomConnectorDefinition, "command" | "args">;

function sameCommand(a: Runs, b: Runs): boolean {
  return (
    a.command === b.command &&
    a.args.length === b.args.length &&
    a.args.every((arg, index) => arg === b.args[index])
  );
}

/**
 * Whether a computer is asked to start what a press saves. An edit from an
 * address isn't: Cancel could not bring back the key that went with it.
 */
export function startsCommand(
  definition: CustomConnectorDefinition,
  saved: ConfigurationConnectorServer | null,
  savedBefore: boolean,
): boolean {
  if (definition.transport !== "stdio") return false;
  if (saved === null) return true;
  return (
    saved.command !== null &&
    saved.item !== null &&
    (savedBefore || !sameCommand(definition, saved))
  );
}

function definitionOf(
  server: ConfigurationConnectorServer,
): CustomConnectorDefinition {
  const { name, url, command, args } = server;
  const transport = url === null ? "stdio" : "http";
  return { name, transport, url, command, args };
}

const NO_SWITCHES: McpServerSwitches = { toolToggles: {}, offFor: [] };

/** Whether the connector still is what the form saved, and nobody else's. */
function isStill(
  server: ConfigurationConnectorServer,
  { serverId, definition }: SavedCommand,
  switches: McpServerSwitches,
): boolean {
  return (
    server.item !== null &&
    sameMcpServerSwitches(server.item, switches) &&
    server.serverId === serverId &&
    server.name === definition.name &&
    server.url === definition.url &&
    sameCommand(server, definition)
  );
}

/** Taken back, or somebody else's by now. */
function isOver({
  outcome,
  reason,
}: EnvironmentConfigurationWriteResponse): boolean {
  return outcome === "saved" || reason === "revision_conflict";
}

/**
 * Tries a command the form has saved. Until a computer started it, or the
 * person was told how it stands, closing the form removes a new connector and
 * gives an edited one its earlier version back.
 */
export function useCommandTrial(
  environmentId: string,
  saved: ConfigurationConnectorServer | null,
): CommandTrial {
  const startCommand = useCommandStart();
  const listed = useConfigurationMcpServersQuery(false);
  const remove = useSeenMcpServerRemove();
  const pressNow = useCloudSavePress();
  const canEdit = useCanEditConfigurationNow();
  // The form is closed by the time this is sent, so nothing clears it then.
  const earlier = useRef<CustomConnectorSubmission | null>(null);
  const restore = useCustomConnectorSave(
    () => {
      const submitted = earlier.current;
      earlier.current = null;
      if (submitted === null) throw new Error("There is nothing to restore");
      return submitted;
    },
    () => true,
  );
  const cancelled = useRef(false);
  const unanswered = useRef<SavedCommand | null>(null);
  /** `unanswered` as the form saved it: the only version that is taken back. */
  const ours = useRef<ConfigurationConnectorServer | null>(null);
  /** The form leaves them as they were, so any others are somebody else's. */
  const switches = useRef<McpServerSwitches>(saved?.item ?? NO_SWITCHES);
  /** What closing the form goes back to, null for no connector at all. */
  const kept = useRef(saved === null ? null : definitionOf(saved));

  /**
   * The connector as the form saved it, null once somebody else changed it. A
   * list reads the connectors and their items apart, so an item is known to be
   * the command's only when a later list still has the command.
   */
  const readBack = async (
    command: SavedCommand,
  ): Promise<ConfigurationConnectorServer | null> => {
    const read = async (): Promise<ConfigurationConnectorServer | null> => {
      const { data } = await listed.refetch({ throwOnError: true });
      return (
        data?.find((server) => isStill(server, command, switches.current)) ??
        null
      );
    };
    const first = await read();
    if (first === null) return null;
    const later = await read();
    return later?.item?.revision === first.item?.revision ? first : null;
  };

  /** What may be taken back: the command as the form saved it, while it is that. */
  const readOurs = async (
    command: SavedCommand,
  ): Promise<ConfigurationConnectorServer | null> => {
    const now = await readBack(command);
    const own = ours.current ?? now;
    return now?.item?.revision === own?.item?.revision ? own : null;
  };

  const removeNew = async (command: SavedCommand): Promise<boolean> => {
    const pressed = pressNow(null);
    const seen = await readOurs(command);
    if (seen === null || seen.item === null) return true;
    return isOver(
      await remove.mutateAsync({
        environmentId,
        serverId: command.serverId,
        item: seen.item,
        pressed,
      }),
    );
  };

  const bringBack = async (
    command: SavedCommand,
    definition: CustomConnectorDefinition,
  ): Promise<boolean> => {
    const pressed = pressNow(null);
    const seen = await readOurs(command);
    if (seen === null) return true;
    earlier.current = {
      seen,
      definition,
      credential: {},
      awaitsSignIn: false,
      switchOn: false,
    };
    return isOver(
      await restore.mutateAsync({
        environmentId,
        serverId: command.serverId,
        fence: null,
        pressed,
      }),
    );
  };

  const takeBack = (): void => {
    const command = unanswered.current;
    unanswered.current = null;
    if (command === null) return;
    const [taken, failure] =
      kept.current === null
        ? [removeNew(command), REMOVE_FAILED]
        : [bringBack(command, kept.current), SAVE_FAILED];
    void taken
      .catch(() => false)
      .then((done) => {
        if (!done) toast.error(failure);
      });
  };

  const isCancelled = (): boolean => cancelled.current;
  return {
    start: async (command, pressedAt) => {
      unanswered.current = command;
      ours.current = null;
      if (isCancelled()) {
        takeBack();
        return { start: { kind: "cancelled" }, from: "" };
      }
      const { start, from } = await startCommand(
        environmentId,
        async () => {
          const server = await readBack(command);
          ours.current ??= server;
          return server;
        },
        isCancelled,
        pressedAt + START_LIMIT_MS,
      );
      if (isCancelled()) return { start: { kind: "cancelled" }, from: "" };
      if (start === null) return { start: { kind: "failed" }, from };
      unanswered.current = null;
      kept.current = command.definition;
      return { start, from };
    },
    version: () => ours.current,
    replaced: () => {
      unanswered.current = null;
      ours.current = null;
    },
    startOver: () => {
      kept.current = null;
      ours.current = null;
    },
    cancel: () => {
      cancelled.current = true;
      if (canEdit()) takeBack();
    },
  };
}
