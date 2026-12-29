import { toast } from "sonner";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { use, useLayoutEffect, useRef } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryState,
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
  isBotConnectorOutage,
  refreshBotConnectorReads,
  refreshConnectorUsage,
  retryBotConnectorRead,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useReadOnReturn } from "@/hooks/bot-connectors/use-read-on-return";
import { DISCONNECT_FAILED } from "@/hooks/environment/use-direct-connector-action";
import { LINK_COPY_FAILED } from "@/hooks/environment/use-linear-connector-writes";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { connectorServicesViewerFilter } from "@/hooks/environment/use-connector-services";
import {
  selectMutationVariables,
  useMutationStateOf,
} from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { platformOriginFromSignInUrl } from "@/lib/auth/platform-base-url";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { useConnectorLauncher } from "@/lib/links/open-external-link";
import { writeClipboardTextWhenReady } from "@/lib/native-clipboard";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
  isBotConnectorRead,
} from "@/lib/query-keys";
import { RunnerHostContext } from "@/providers/runner-host-context";
import type { ServiceNames } from "./use-bot-service-name";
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

// TanStack counts errors over a query's lifetime. All observers of that
// query share the count at recovery, even when the row itself is unchanged.
const errorsBeforeOutage = new WeakMap<object, number>();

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
  readonly pending: (action: Action) => boolean;
  readonly copied: boolean;
  readonly canRename: boolean;
  readonly allowed: (action: Action) => boolean;
  readonly press: (action: Action) => void;
}

export function botLinearAppQueryOptions(
  viewer: BotConnectorViewer,
  bot: Key,
  watch:
    | false
    | { readonly renamedTo: string | undefined; readonly client: QueryClient },
) {
  return queryOptions<Row>({
    queryKey: botConnectorQueryKeys.linearApp(viewer, bot),
    // A refused observer stays active so sign-in recovery re-reads it instead
    // of clearing the failure and exposing the last successful actions.
    enabled: viewer.ready,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    meta: signInReadMeta(viewer.userId, null),
    retry: retryBotConnectorRead,
    staleTime: 0,
    refetchInterval: (entry) => {
      const { state } = entry;
      if (state.error && isBotConnectorOutage(state.error)) {
        if (!watch) return false;
        const failures =
          state.errorUpdateCount - (errorsBeforeOutage.get(entry) ?? 0);
        return Math.min(300_000, 30_000 * 2 ** (failures - 1));
      }
      // Without data, a new fetch clears the error before it has succeeded.
      if (state.status !== "pending" || state.errorUpdateCount === 0)
        errorsBeforeOutage.set(entry, state.errorUpdateCount);
      if (!watch || state.error) return false;
      const row = state.data;
      if (
        watch.renamedTo === undefined ||
        row?.state !== "connected" ||
        row.name === watch.renamedTo
      )
        return interval(row);
      // A pinned Linear name will not converge on the new bot title.
      const names =
        row.ref &&
        watch.client.getQueryData<ServiceNames | null>(
          botConnectorQueryKeys.serviceName(viewer, bot, "linear", [
            row.ref.installKey,
          ]),
        );
      return names?.[0].followsDisplayName === false ? interval(row) : 1_000;
    },
    queryFn: async ({ signal, client }) => {
      const { linearApp } = await linearClient(viewer).getLinearApp(bot);
      if (!signal.aborted) refreshRelated(client, viewer, bot, linearApp);
      return linearApp;
    },
  });
}

/** Only a press may use a one-time URL. Reads, including resume, hold the row alone. */
export function useBotLinearApp(bot: Key, canEdit: boolean): BotLinearApp {
  const viewer = useBotConnectorViewer();
  const client = useQueryClient();
  const runner = use(RunnerHostContext);
  const { openLaunch } = useConnectorLauncher();
  const renamed = useRecentBotRename(bot.taskId, bot.botChatId);
  const mutationKey = botConnectorMutationKeys.writeLinearApp(viewer, bot);
  const options = botLinearAppQueryOptions(viewer, bot, {
    renamedTo: renamed?.title,
    client,
  });
  const { queryKey } = options;
  const query = useQuery(options);
  useReadOnReturn(
    query.refetch,
    viewer.ready && (query.error === null || isBotConnectorOutage(query.error)),
  );
  const { copied, copyWith } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: () => toast.error(LINK_COPY_FAILED),
  });
  const mayEdit = useLiveFlag(canEdit && viewer.ready);
  const currentKey = useRef(mutationKey[1]);
  useLayoutEffect(() => {
    currentKey.current = mutationKey[1];
  }, [mutationKey]);
  const current = () =>
    mayEdit() &&
    currentKey.current === mutationKey[1] &&
    liveSignIn(viewer.client, viewer.signIn) !== null;
  const { data, isSuccess } = query;
  const eligible = (action: Action): boolean =>
    canEdit &&
    isSuccess &&
    data.state !== "unavailable" &&
    data.actions.includes(action) &&
    (action === "connect" || data.ref !== null) &&
    (data.state !== "naming" || action === "disconnect");
  const allowed = (action: Action) =>
    query.failureCount === 0 && eligible(action);
  const read = () => client.getQueryState<Row>(queryKey);
  async function reconcile(before: QueryState<Row>, row: Row) {
    // Query state changes even if structural sharing kept the same row.
    // Another window may have cancelled and returned to the original state.
    if (!current())
      throw new BotConnectorSettingsError({ kind: "unauthorized" });
    if (before !== read() || before.fetchStatus !== "idle") {
      const latest = read();
      if (latest?.error && !isBotConnectorOutage(latest.error))
        throw latest.error;
      await client.cancelQueries({ queryKey, exact: true });
      await client.fetchQuery(options);
    } else {
      refreshRelated(client, viewer, bot, row);
      client.setQueryData(queryKey, row);
    }
  }
  const mutation = usePressCapturedMutation(
    () => {
      const before = read();
      if (
        before?.status !== "success" ||
        before.fetchFailureCount > 0 ||
        before.data !== data
      )
        throw new BotConnectorSettingsError({ kind: "unauthorized" });
      return before;
    },
    {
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
        await reconcile(before, reply.linearApp);
        const stillActive = () => {
          const latest = read();
          return (
            current() &&
            latest?.status === "success" &&
            matchesReply(latest.data, reply.linearApp) &&
            (action !== "copy" ||
              latest.data?.actions.includes("copy") === true)
          );
        };
        if (deliver) deliver(adminLink(reply, stillActive(), origin));
        else if (
          reply.launchUrl &&
          origin &&
          isLinearUiUrl(reply.launchUrl, origin, "/connect/launch") &&
          ["connect", "reconnect", "approve"].includes(action)
        ) {
          try {
            await openLaunch(
              new URL(reply.launchUrl).hash.slice(1),
              stillActive,
            );
          } catch {
            if (current()) toast.error(COPY.browserFailed);
          }
        }
      },
      onError: () => {
        const error = read()?.error;
        if (error && !isBotConnectorOutage(error)) return;
        return client.invalidateQueries({ queryKey, exact: true });
      },
    },
  );
  const [writing] = useMutationStateOf(
    { mutationKey, status: "pending" },
    selectMutationVariables,
  );
  const busy = writing !== undefined;
  const pending = (action: Action) =>
    isRecord(writing) && writing.action === action;
  const press = (action: Action): void => {
    if (!allowed(action) || !current() || client.isMutating({ mutationKey }))
      return;
    const link = action === "copy" ? Promise.withResolvers<string>() : null;
    if (link) copyWith(() => writeClipboardTextWhenReady(link.promise));
    void mutation
      .mutateAsync({ action, deliver: link?.resolve ?? null })
      .catch(() => {
        if (link) link.reject(new Error(LINK_COPY_FAILED));
        else if (current()) toast.error(pressFailure(action));
      });
  };
  return {
    query,
    busy,
    pending,
    copied,
    canRename: eligible("disconnect"),
    allowed,
    press,
  };
}

function pressFailure(action: Action): string {
  if (action === "cancel") return COPY.cancelFailed;
  if (action === "disconnect") return DISCONNECT_FAILED;
  return "Couldn't connect. Try again.";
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
