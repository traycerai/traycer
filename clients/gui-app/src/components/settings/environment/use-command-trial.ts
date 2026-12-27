import { useRef } from "react";
import { toast } from "sonner";
import type {
  CommandStart,
  CustomConnectorDefinition,
} from "@traycer/protocol/environment/custom-connector-form-body";
import type {
  ConfigurationConnectorServer,
  SeenMcpServerItem,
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

/** A command as the form saved it. */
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
  ) => Promise<
    CommandStart | { readonly kind: "failed" } | { readonly kind: "cancelled" }
  >;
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

/** Whether the connector still is what the form saved, and nobody else's. */
function isStill(
  server: ConfigurationConnectorServer,
  { serverId, definition }: SavedCommand,
): boolean {
  return (
    server.serverId === serverId &&
    server.name === definition.name &&
    server.url === definition.url &&
    sameCommand(server, definition)
  );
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
  /** The item of `unanswered` as it was first read, before anybody else's change. */
  const firstSeen = useRef<SeenMcpServerItem | null>(null);
  /** What closing the form goes back to, null for no connector at all. */
  const kept = useRef(saved === null ? null : definitionOf(saved));

  /** The connector as the form saved it, null once somebody else changed it. */
  const readBack = async (
    command: SavedCommand,
  ): Promise<ConfigurationConnectorServer | null> => {
    const { data } = await listed.refetch({ throwOnError: true });
    return data?.find((server) => isStill(server, command)) ?? null;
  };

  /** False when the new connector could not be removed. */
  const removeNew = async (command: SavedCommand): Promise<boolean> => {
    const pressed = pressNow(null);
    const item = firstSeen.current ?? (await readBack(command))?.item ?? null;
    if (item === null) return true;
    const { outcome, reason } = await remove.mutateAsync({
      environmentId,
      serverId: command.serverId,
      item,
      pressed,
    });
    return outcome === "saved" || reason === "revision_conflict";
  };

  /** False when the earlier version could not be brought back. */
  const bringBack = async (
    command: SavedCommand,
    definition: CustomConnectorDefinition,
  ): Promise<boolean> => {
    const pressed = pressNow(null);
    const seen = await readBack(command);
    if (seen === null) return true;
    earlier.current = {
      seen,
      definition,
      credential: {},
      awaitsSignIn: false,
      switchOn: false,
    };
    const { outcome } = await restore.mutateAsync({
      environmentId,
      serverId: command.serverId,
      fence: null,
      pressed,
    });
    return outcome === "saved";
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
      firstSeen.current = null;
      if (isCancelled()) {
        takeBack();
        return { kind: "cancelled" };
      }
      const start = await startCommand(
        environmentId,
        async () => {
          const server = await readBack(command);
          firstSeen.current ??= server?.item ?? null;
          return server;
        },
        isCancelled,
        pressedAt + START_LIMIT_MS,
      );
      if (isCancelled()) return { kind: "cancelled" };
      if (start === null) return { kind: "failed" };
      unanswered.current = null;
      kept.current = command.definition;
      return start;
    },
    replaced: () => {
      unanswered.current = null;
    },
    startOver: () => {
      kept.current = null;
    },
    cancel: () => {
      cancelled.current = true;
      if (canEdit()) takeBack();
    },
  };
}
