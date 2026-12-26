import { use, useLayoutEffect, useRef } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  isLinearUiUrl,
  type Action,
  type Key,
  type Reply,
  type Row,
  type Stamp,
} from "@traycer/protocol/environment/connector-linear-app";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  BotConnectorSettingsError,
  refreshBotConnectorReads,
  refreshConnectorUsage,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useReadOnReturn } from "@/hooks/bot-connectors/use-read-on-return";
import { connectorServicesViewerFilter } from "@/hooks/environment/use-connector-services";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { platformOriginFromSignInUrl } from "@/lib/auth/platform-base-url";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useConnectorLauncher } from "@/lib/links/open-external-link";
import { writeClipboardTextWhenReady } from "@/lib/native-clipboard";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  isBotConnectorRead,
} from "@/lib/query-keys";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useRecentBotRename } from "@/stores/task-bots/bot-rename-store";

function linearClient(viewer: BotConnectorViewer) {
  return {
    getLinearApp(bot: Key): Promise<Reply> {
      return sendBotConnectorRead(viewer, { op: "linear-app.get", bot });
    },
    connectLinearApp(bot: Key): Promise<Reply> {
      return sendBotConnectorRead(viewer, { op: "linear-app.connect", bot });
    },
    changeLinearApp(
      action: Exclude<Action, "connect">,
      write: Key & Stamp,
    ): Promise<Reply> {
      return sendBotConnectorRead(viewer, {
        op: "linear-app.change",
        action,
        write,
      });
    },
  };
}

function refreshRelated(
  client: QueryClient,
  viewer: BotConnectorViewer,
  bot: Key,
  after: Row,
): void {
  const before = client.getQueryData<Row>(
    botConnectorQueryKeys.linearApp(viewer, bot),
  );
  if (
    before === undefined ||
    (before.state === after.state &&
      before.name === after.name &&
      before.ref?.installKey === after.ref?.installKey)
  )
    return;
  void refreshConnectorUsage(client);
  if (viewer.userId !== null)
    void client.invalidateQueries(connectorServicesViewerFilter(viewer.userId));
  void refreshBotConnectorReads(client, {
    predicate: ({ queryKey }) =>
      queryKey[1] !== "linear-app" && isBotConnectorRead(queryKey, viewer, bot),
  });
}

function interval(row: Row | undefined): number | false {
  switch (row?.state) {
    case "unavailable":
    case undefined:
      return false;
    case "waiting":
    case "naming":
      return 3_000;
    case "needs_admin":
    case "waiting_admin":
      return 5_000;
    default:
      // A rename, removal or another editor's Add can start outside this window.
      return 30_000;
  }
}

export interface BotLinearApp {
  readonly query: UseQueryResult<Row>;
  readonly busy: boolean;
  readonly allowed: (action: Action) => boolean;
  readonly press: (action: Action) => void;
}

/** Only a press may use a one-time URL. Reads, including resume, hold the row alone. */
export function useBotLinearApp(bot: Key, canEdit: boolean): BotLinearApp {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const runner = use(RunnerHostContext);
  const { openLaunch } = useConnectorLauncher();
  const renamed = useRecentBotRename(bot.taskId, bot.botChatId);
  const queryKey = botConnectorQueryKeys.linearApp(viewer, bot);
  const mutationKey = botConnectorMutationKeys.writeLinearApp(viewer, bot);
  const options = queryOptions<Row>({
    queryKey,
    enabled: viewer.ready,
    meta: signInReadMeta(viewer.userId, null),
    retry: retryBotConnectorRead,
    staleTime: 0,
    refetchInterval: ({ state }) =>
      renamed &&
      state.data?.state === "connected" &&
      state.data.name !== renamed.title
        ? 1_000
        : interval(state.data),
    queryFn: async ({ signal, client }) => {
      const { linearApp } = await linearClient(viewer).getLinearApp(bot);
      if (!signal.aborted) refreshRelated(client, viewer, bot, linearApp);
      return linearApp;
    },
  });
  const query = useQuery(options);
  useReadOnReturn(query.refetch, viewer.ready);
  const mayEdit = useLiveFlag(canEdit && viewer.ready);
  const currentKey = useRef(mutationKey[1]);
  useLayoutEffect(() => {
    currentKey.current = mutationKey[1];
  }, [mutationKey]);
  const current = () =>
    mayEdit() &&
    currentKey.current === mutationKey[1] &&
    liveSignIn(viewer.client, viewer.signIn) !== null;
  const { data } = query;
  const allowed = (action: Action): boolean =>
    canEdit &&
    data !== undefined &&
    data.state !== "unavailable" &&
    data.actions.includes(action) &&
    (action === "connect" || data.ref !== null) &&
    (data.state !== "naming" || action === "disconnect");
  const read = () => client.getQueryState<Row>(queryKey);
  const mutation = usePressCapturedMutation(read, {
    mutationKey,
    retry: false,
    mutationFn: async (
      {
        action,
        deliver,
      }: { action: Action; deliver: ((url: string) => void) | null },
      before,
    ) => {
      if (!current() || !allowed(action) || !data)
        throw new BotConnectorSettingsError({ kind: "unauthorized" });
      const origin = runner && platformOriginFromSignInUrl(runner.signInUrl);
      const outgoing = linearClient(viewer);
      const { ref } = data;
      let reply: Reply;
      if (action === "connect") reply = await outgoing.connectLinearApp(bot);
      else if (ref)
        reply = await outgoing.changeLinearApp(action, { ...bot, ...ref });
      else throw new BotConnectorSettingsError({ kind: "unavailable" });
      // Query state changes even if structural sharing kept the same row.
      // Another window may have cancelled and returned to the original state.
      if (before !== read() || before?.fetchStatus !== "idle") {
        await client.cancelQueries({ queryKey, exact: true });
        await client.fetchQuery(options);
      } else {
        refreshRelated(client, viewer, bot, reply.linearApp);
        client.setQueryData(queryKey, reply.linearApp);
      }
      const stillActive = () => {
        const latest = read();
        return (
          current() &&
          latest?.status === "success" &&
          matchesReply(latest.data, reply.linearApp)
        );
      };
      if (deliver) deliver(adminLink(reply, stillActive(), origin));
      else if (
        reply.launchUrl &&
        origin &&
        isLinearUiUrl(reply.launchUrl, origin, "/connect/launch") &&
        ["connect", "reconnect", "approve"].includes(action)
      )
        await openLaunch(new URL(reply.launchUrl).hash.slice(1), stillActive);
    },
    onError: () => client.invalidateQueries({ queryKey, exact: true }),
  });
  const busy = useIsMutatingOf({ mutationKey }) !== 0;
  const press = (action: Action): void => {
    if (!allowed(action) || !current() || client.isMutating({ mutationKey }))
      return;
    const link = action === "copy" ? Promise.withResolvers<string>() : null;
    if (link)
      void writeClipboardTextWhenReady(link.promise).catch(() => undefined);
    void mutation
      .mutateAsync({ action, deliver: link?.resolve ?? null })
      .catch(() => link?.reject(new Error("Couldn't copy the link.")));
  };
  return { query, busy, allowed, press };
}

function matchesReply(row: Row | undefined, reply: Row): boolean {
  return (
    row?.state === reply.state &&
    row.ref?.installKey === reply.ref?.installKey &&
    row.ref?.ownershipGeneration === reply.ref?.ownershipGeneration &&
    row.ref?.stamp === reply.ref?.stamp
  );
}

function adminLink(
  reply: Reply,
  current: boolean,
  origin: string | null,
): string {
  const url = reply.adminLink?.url;
  if (
    !current ||
    !url ||
    !origin ||
    !isLinearUiUrl(url, origin, "/linear/approve")
  )
    throw new BotConnectorSettingsError({ kind: "unavailable" });
  return url;
}
