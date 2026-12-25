import { useState } from "react";
import {
  useQueryClient,
  type Mutation,
  type MutationCache,
} from "@tanstack/react-query";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
  ConnectorStandingAction,
} from "@traycer/protocol/environment/connector-bot-settings";
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  refreshBotConnectorReads,
  sendBotConnectorCall,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  bindingWrite,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  bindingsSnapshot,
  holdBindings,
  refreshBindings,
  refreshBotReads,
  sendPause,
  withAnswer,
  type BindingsWrite,
} from "@/hooks/bot-triggers/bindings-cache";
import type { BotBindingsList } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

/** One press on what a bot listens to or may do, sent as it is made. */
export type TriggerChange =
  | {
      readonly op: "pause" | "resume" | "undo";
      /** Several where several triggers brought the same event. */
      readonly bindingIds: readonly string[];
    }
  | {
      readonly op: "remove";
      readonly bindingId: string;
      /** The mentions the same binding answers, which stay. Null for none. */
      readonly keep: readonly TriggerDraft[] | null;
    }
  /** Ends what the bot may do in a service without asking. */
  | { readonly op: "ask-again"; readonly action: ConnectorStandingAction };

export interface TriggerChangeAnswer {
  /** Whether all of it was written. */
  readonly saved: boolean;
  /** The trigger a "remove" took away, where "undo" can bring it back. */
  readonly restorable: ConnectorBindingDetails | null;
}

export interface TriggerChanges {
  /**
   * Null, with nothing sent, while a press on the same trigger is still on
   * its way, from here or from any other place that shows it.
   */
  readonly applyTriggerChange: (
    change: TriggerChange,
  ) => Promise<TriggerChangeAnswer | null>;
  /** What waits for an answer: binding ids, and `standingId`s. */
  readonly pending: ReadonlySet<string>;
  /** What presses here couldn't save, each until the next press on it. */
  readonly failed: ReadonlySet<string>;
}

/** How `pending` and `failed` name what a bot may do without asking. */
export function standingId(action: ConnectorStandingAction): string {
  return JSON.stringify([action.provider, action.action]);
}

/**
 * Changes a bot's triggers one press at a time. An answer goes into the bot's
 * bindings read, so every place that draws a trigger shows the same.
 */
export function useTriggerChanges(bot: ConnectorBotKey): TriggerChanges {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  const mutationKey = botConnectorMutationKeys.changeTriggers(viewer, bot);
  const pending = new Set(
    useMutationStateOf({ mutationKey, status: "pending" }, changedIds).flat(),
  );
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  return {
    pending,
    failed,
    applyTriggerChange: async (change) => {
      const ids = idsOf(change);
      const mutations = queryClient.getMutationCache();
      if (onItsWay(mutations, mutationKey, ids)) return null;
      setFailed((current) => new Set([...current].filter(notIn(ids))));
      const { refused, restorable } = await mutations
        .build(queryClient, {
          mutationKey: [...mutationKey, ids],
          mutationFn: (): Promise<SentChange> => {
            const { client, signIn } = viewer;
            const origin = liveSignIn(client, signIn);
            if (origin === null)
              return Promise.resolve({ refused: ids, restorable: null });
            return sendChange(
              {
                client,
                origin,
                scope: { client, signIn },
                bot,
                queryClient,
                cacheBehind: { current: false },
              },
              change,
            );
          },
        })
        .execute(undefined);
      if (refused.length > 0)
        setFailed((current) => new Set([...current, ...refused]));
      return { saved: refused.length === 0, restorable };
    },
  };
}

interface SentChange extends Pick<TriggerChangeAnswer, "restorable"> {
  /** The ids whose write the server refused or never answered. */
  readonly refused: readonly string[];
}

function notIn(ids: readonly string[]): (id: string) => boolean {
  return (id) => !ids.includes(id);
}

function idsOf(change: TriggerChange): readonly string[] {
  switch (change.op) {
    case "ask-again":
      return [standingId(change.action)];
    case "remove":
      return [change.bindingId];
    case "pause":
    case "resume":
    case "undo":
      return change.bindingIds;
  }
}

function changedIds(mutation: Mutation): readonly string[] {
  const ids: unknown = mutation.options.mutationKey?.at(-1);
  return Array.isArray(ids)
    ? ids.filter((id): id is string => typeof id === "string")
    : [];
}

function onItsWay(
  mutations: MutationCache,
  mutationKey: readonly unknown[],
  ids: readonly string[],
): boolean {
  return mutations
    .findAll({ mutationKey, status: "pending" })
    .some((mutation) => changedIds(mutation).some((id) => ids.includes(id)));
}

/** Tries every part, so one refusal doesn't leave the others unsent. */
async function sendChange(
  io: BindingsWrite,
  change: TriggerChange,
): Promise<SentChange> {
  const refused: string[] = [];
  let restorable: ConnectorBindingDetails | null = null;
  for (const id of idsOf(change)) {
    try {
      restorable = await sendPart(io, change, id);
    } catch {
      refused.push(id);
    }
  }
  // After a refusal, the list this was pressed on may be behind the server's.
  if (refused.length > 0) void refreshBotReads(io);
  else if (change.op !== "ask-again") void refreshBindings(io);
  return { refused, restorable };
}

/** Answers the trigger it removed, where the server can bring it back. */
async function sendPart(
  io: BindingsWrite,
  change: TriggerChange,
  id: string,
): Promise<ConnectorBindingDetails | null> {
  switch (change.op) {
    case "pause":
    case "resume":
      await sendPause(
        io,
        id,
        change.op === "pause",
        listedBinding(io, id).updatedAt,
      );
      return null;
    case "undo":
      await sendUndo(io, id);
      return null;
    case "remove":
      return sendRemove(io, change);
    case "ask-again":
      await sendAskAgain(io, change.action);
      return null;
  }
}

/** Throws for a trigger that was removed since, or a list not read yet. */
function listedBinding(
  io: BindingsWrite,
  bindingId: string,
): ConnectorBindingDetails {
  const row = io.queryClient
    .getQueryData<BotBindingsList>(
      botConnectorQueryKeys.bindings(io.scope, io.bot),
    )
    ?.bindings.find(({ id }) => id === bindingId);
  if (row === undefined) throw new Error("trigger not listed");
  return row;
}

async function sendUndo(io: BindingsWrite, bindingId: string): Promise<void> {
  const seen = bindingsSnapshot(io);
  const { binding } = await sendBotConnectorCall(
    io.client,
    { op: "bindings.restore", write: { ...io.bot, bindingId } },
    io.origin,
  );
  holdBindings(io, seen, (rows) => withAnswer(rows, binding));
}

async function sendRemove(
  io: BindingsWrite,
  { bindingId, keep }: Extract<TriggerChange, { readonly op: "remove" }>,
): Promise<ConnectorBindingDetails | null> {
  const row = listedBinding(io, bindingId);
  const seen = bindingsSnapshot(io);
  if (keep !== null) {
    const write = bindingWrite(row, row.scopeKey, keep);
    if (write === null) throw new Error("mentions can't be kept");
    const { binding } = await sendBotConnectorCall(
      io.client,
      { op: "bindings.update", binding: write },
      io.origin,
    );
    holdBindings(io, seen, (rows) => withAnswer(rows, binding));
    return null;
  }
  const { restorable } = await sendBotConnectorCall(
    io.client,
    { op: "bindings.remove", query: { ...io.bot, bindingId } },
    io.origin,
  );
  holdBindings(io, seen, (rows) => rows.filter(({ id }) => id !== bindingId));
  return restorable === true ? row : null;
}

async function sendAskAgain(
  io: BindingsWrite,
  action: ConnectorStandingAction,
): Promise<void> {
  await sendBotConnectorCall(
    io.client,
    { op: "standing.remove", query: { ...io.bot, ...action } },
    io.origin,
  );
  void refreshBotConnectorReads(io.queryClient, {
    queryKey: botConnectorQueryKeys.standing(io.scope, io.bot),
  });
}
