import {
  useQueryClient,
  type Mutation,
  type MutationCache,
} from "@tanstack/react-query";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  refreshBotConnectorReads,
  sendBotConnectorCall,
  useBotConnectorViewer,
  type BotConnectorViewer,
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
  triggerServiceUnread,
  withAnswer,
  type BindingsWrite,
} from "@/hooks/bot-triggers/bindings-cache";
import { botBindingsQueryOptions } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { createWindowKept } from "@/components/task-bots/window-kept";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

/** One press on what a bot listens to, sent as it is made. */
export type TriggerChange =
  | {
      readonly op: "undo";
      readonly provider: ConnectorBindingDetails["provider"];
      readonly bindingIds: readonly string[];
    }
  | {
      readonly op: "pause" | "resume";
      /** Several where several triggers brought the same event. */
      readonly bindingIds: readonly string[];
    }
  | {
      readonly op: "remove";
      readonly bindingId: string;
      /** The mentions the same binding answers, which stay. Null for none. */
      readonly keep: readonly TriggerDraft[] | null;
    };

export interface TriggerChangeAnswer {
  /** Whether all of it was written. */
  readonly saved: boolean;
  /** The ids whose write the server refused or never answered. */
  readonly refused: readonly string[];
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
  /** The ids of the triggers that wait for an answer. */
  readonly pending: ReadonlySet<string>;
  /** The ids a press here couldn't save, each until the next press on it. */
  readonly failed: ReadonlySet<string>;
}

const useKeptFailed = createWindowKept<ReadonlySet<string>>(new Set());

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
  const [failed, setFailed] = useKeptFailed();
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
                scope: viewer,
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
      return { saved: refused.length === 0, refused, restorable };
    },
  };
}

type SentChange = Omit<TriggerChangeAnswer, "saved">;

function notIn(ids: readonly string[]): (id: string) => boolean {
  return (id) => !ids.includes(id);
}

function idsOf(change: TriggerChange): readonly string[] {
  return change.op === "remove" ? [change.bindingId] : change.bindingIds;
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

interface ChangeWrite extends BindingsWrite {
  readonly scope: BotConnectorViewer;
}

/** Tries every part, so one refusal doesn't leave the others unsent. */
async function sendChange(
  io: ChangeWrite,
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
  const reread = refused.length > 0 ? refreshBotReads(io) : refreshBindings(io);
  // The list doesn't show an answer that came while it was being read. A press
  // on the row it still shows would go out with the old stamp.
  if (io.cacheBehind.current) await reread;
  return { refused, restorable };
}

/** Answers the trigger it removed, where the server can bring it back. */
async function sendPart(
  io: ChangeWrite,
  change: TriggerChange,
  id: string,
): Promise<ConnectorBindingDetails | null> {
  switch (change.op) {
    case "pause":
    case "resume": {
      const { updatedAt, provider } = await listedBinding(io, id);
      requireRead(io, provider);
      await sendPause(io, id, change.op === "pause", updatedAt);
      return null;
    }
    case "undo":
      requireRead(io, change.provider);
      await sendUndo(io, id);
      return null;
    case "remove":
      return sendRemove(io, change);
  }
}

/**
 * The trigger as the list on the screen has it. Where no list is, one read
 * earlier may be old, so it is read now. Throws for a trigger not in it.
 */
async function listedBinding(
  io: ChangeWrite,
  bindingId: string,
): Promise<ConnectorBindingDetails> {
  const options = botBindingsQueryOptions(io.scope, io.bot, true);
  const { queryClient } = io;
  const shown = queryClient
    .getQueryCache()
    .find({ queryKey: options.queryKey, exact: true })
    ?.isActive()
    ? queryClient.getQueryData(options.queryKey)
    : undefined;
  const { bindings } =
    shown ?? (await queryClient.fetchQuery({ ...options, staleTime: 0 }));
  const row = bindings.find(({ id }) => id === bindingId);
  if (row === undefined) throw new Error("trigger not listed");
  return row;
}

function requireRead(io: ChangeWrite, provider: string): void {
  if (triggerServiceUnread(io.queryClient, io.scope, io.bot, provider))
    throw new Error("trigger service unread");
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
  io: ChangeWrite,
  { bindingId, keep }: Extract<TriggerChange, { readonly op: "remove" }>,
): Promise<ConnectorBindingDetails | null> {
  const row = await listedBinding(io, bindingId);
  requireRead(io, row.provider);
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
  // The bot has to ask again before it sets up another one.
  if (row.provider === "traycer")
    void refreshBotConnectorReads(io.queryClient, {
      queryKey: botConnectorQueryKeys.standing(io.scope, io.bot),
    });
  return restorable === true ? row : null;
}
