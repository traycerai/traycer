import { useState } from "react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type {
  Key,
  Row,
} from "@traycer/protocol/environment/connector-linear-app";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import {
  botConnectorRefusal,
  refreshBotConnectorReads,
  sendBotConnectorRead,
  useBotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { botLinearAppQueryOptions } from "@/hooks/bot-connectors/use-bot-linear-app";
import { connectorServicesViewerFilter } from "@/hooks/environment/use-connector-services";
import { DISCONNECT_FAILED } from "@/hooks/environment/use-direct-connector-action";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  isBotConnectorRead,
} from "@/lib/query-keys";
import type { ServiceBulkRemoval, UseServiceBulkRemoval } from "./types";

/** A bot's own Linear app, as the question shows it. */
interface Shown {
  readonly name: string;
  readonly installKey: string;
  /** Changes when the app is removed and added again. */
  readonly ownershipGeneration: string;
}

function keyOf(bot: ConnectorUsageBot): Key {
  const { taskId, botOwnerKey, botChatId } = bot;
  return { taskId, botOwnerKey, botChatId };
}

/** What Remove from Linear sends for this row, or null where it isn't offered. */
function removableRef(row: Row) {
  return row.state !== "unavailable" && row.actions.includes("disconnect")
    ? row.ref
    : null;
}

/** Takes each bot's own app out of Linear. The team's connection stays. */
export const useLinearBulkRemoval: UseServiceBulkRemoval = ({
  bots,
  open,
}): ServiceBulkRemoval => {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const reads = useQueries({
    queries: bots.map((bot) => ({
      ...botLinearAppQueryOptions(viewer, keyOf(bot), false),
      enabled: open && viewer.ready && bot.canEdit !== false,
    })),
  });
  /** The apps whose removal was asked. A retry still knows what it was for. */
  const [asked, setAsked] = useState<ReadonlyMap<string, Shown>>(new Map());

  const shown = bots.map((bot, index): Shown | "reading" | "failed" | null => {
    const known = asked.get(usageBotKey(bot));
    if (known !== undefined) return known;
    if (bot.canEdit === false) return null;
    const read = reads[index];
    if (!open || !read.isFetchedAfterMount || (read.isError && read.isFetching))
      return "reading";
    // A refusal is an answer: this person can't remove that bot.
    if (read.isError)
      return botConnectorRefusal(read.error) === null ? "failed" : null;
    if (read.data === undefined) return "reading";
    const ref = removableRef(read.data);
    return (
      ref && {
        name: read.data.name ?? bot.title,
        installKey: ref.installKey,
        ownershipGeneration: ref.ownershipGeneration,
      }
    );
  });
  const reading = shown.includes("reading");
  const failed = !reading && shown.includes("failed");

  const remove = async (bot: ConnectorUsageBot): Promise<void> => {
    const id = usageBotKey(bot);
    const app = shown[bots.findIndex((one) => usageBotKey(one) === id)];
    if (!app || typeof app === "string") throw new Error(DISCONNECT_FAILED);
    const key = keyOf(bot);
    const mutationKey = botConnectorMutationKeys.writeLinearApp(viewer, key);
    if (client.isMutating({ mutationKey }) > 0)
      throw new Error(DISCONNECT_FAILED);
    setAsked((now) => new Map(now).set(id, app));
    await client
      .getMutationCache()
      .build<void, Error, { action: "disconnect" }, unknown>(client, {
        mutationKey,
        retry: false,
        mutationFn: () => disconnect(key, app),
      })
      .execute({ action: "disconnect" });
  };

  async function disconnect(key: Key, app: Shown) {
    // The removal names the app's latest stamp. It may have moved since the
    // question was read.
    const { linearApp } = await sendBotConnectorRead(viewer, {
      op: "linear-app.get",
      bot: key,
    });
    let after = linearApp;
    // It can be gone already: removed elsewhere, or by a try whose answer was
    // lost.
    let gone = linearApp.ref === null && linearApp.state !== "unavailable";
    const ref = removableRef(linearApp);
    if (
      ref?.installKey === app.installKey &&
      ref.ownershipGeneration === app.ownershipGeneration
    ) {
      const reply = await sendBotConnectorRead(viewer, {
        op: "linear-app.change",
        action: "disconnect",
        write: { ...key, ...ref },
      });
      after = reply.linearApp;
      // Where the app was replaced meanwhile, the answer is the new one.
      gone = after.ref === null;
    }
    const queryKey = botConnectorQueryKeys.linearApp(viewer, key);
    // A read that left before the removal would put the app back.
    await client.cancelQueries({ queryKey, exact: true });
    client.setQueryData<Row>(queryKey, after);
    if (viewer.userId !== null)
      void client.invalidateQueries(
        connectorServicesViewerFilter(viewer.userId),
      );
    void refreshBotConnectorReads(client, {
      predicate: (query) =>
        query.queryKey[1] !== "linear-app" &&
        isBotConnectorRead(query.queryKey, viewer, key),
    });
    if (!gone) throw new Error(DISCONNECT_FAILED);
  }

  return {
    body:
      reading || failed ? null : (
        <span className="flex min-w-0 flex-col gap-2 wrap-anywhere">
          {bots.map((bot, index) => {
            const app = shown[index];
            return app && typeof app !== "string" ? (
              <span key={usageBotKey(bot)}>{app.name}</span>
            ) : null;
          })}
        </span>
      ),
    failed: failed
      ? {
          message: "Couldn't load Linear.",
          retry: () => {
            for (const read of reads) if (read.isError) void read.refetch();
          },
        }
      : null,
    remove: (bot) =>
      remove(bot).catch((cause: unknown) => {
        throw new Error(DISCONNECT_FAILED, { cause });
      }),
  };
};
