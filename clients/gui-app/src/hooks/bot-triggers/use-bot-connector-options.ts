import { useLayoutEffect, useRef, useState } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import type {
  ConnectorBindingOptionsResponse,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import { liveSignIn } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  BotConnectorSettingsError,
  retryBotConnectorRead,
  sendBotConnectorCall,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import { isBotKey, isIdentifier } from "@/hooks/bot-triggers/bot-trigger-model";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { botConnectorQueryKeys } from "@/lib/query-keys";

export type BotTriggerScopeOption = {
  readonly key: string;
  readonly label: string;
};

export type BotTriggerScopeOptions = {
  readonly status:
    | "closed"
    | "loading"
    | "not_connected"
    | "unavailable"
    | "ready";
  readonly options: readonly BotTriggerScopeOption[];
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly loadMore: () => Promise<void>;
};

type ExtraOptionPages = {
  readonly stamp: string;
  readonly options: readonly BotTriggerScopeOption[];
  readonly nextCursor: string | null;
};

function failureKind(error: unknown): string | null {
  return error instanceof BotConnectorSettingsError ? error.failure.kind : null;
}

function uniqueOptions(
  options: readonly BotTriggerScopeOption[],
): readonly BotTriggerScopeOption[] {
  const seen = new Set<string>();
  const unique: BotTriggerScopeOption[] = [];
  for (const option of options) {
    if (seen.has(option.key)) continue;
    seen.add(option.key);
    unique.push(option);
  }
  return unique;
}

function scopeOptionsQuery(input: {
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
  readonly scopeKind: string;
  readonly enabled: boolean;
}) {
  const { viewer, bot, provider, installKey, scopeKind, enabled } = input;
  return queryOptions<ConnectorBindingOptionsResponse>({
    queryKey: botConnectorQueryKeys.options(viewer, bot, {
      provider,
      installKey,
      scopeKind,
    }),
    meta: signInReadMeta(viewer.userId, null),
    queryFn: async () =>
      (
        await sendBotConnectorRead(viewer, {
          op: "options.list",
          query: { ...bot, provider, installKey, scopeKind },
        })
      ).page,
    enabled:
      enabled &&
      viewer.ready &&
      isBotKey(bot) &&
      isIdentifier(installKey) &&
      isIdentifier(scopeKind),
    retry: retryBotConnectorRead,
    refetchOnWindowFocus: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

function scopeStatus(input: {
  readonly enabled: boolean;
  readonly ready: boolean;
  readonly pending: boolean;
  readonly kind: string | null;
  readonly hasPage: boolean;
  readonly laterClosed: boolean;
}): BotTriggerScopeOptions["status"] {
  if (!input.enabled || !input.ready) return "closed";
  if (input.pending) return "loading";
  if (input.kind === "not_connected" || input.laterClosed)
    return "not_connected";
  if (!input.hasPage) return "unavailable";
  return "ready";
}

function cursorOf(
  page: ConnectorBindingOptionsResponse | null,
  extra: ExtraOptionPages,
): string | null {
  if (extra.options.length > 0) return extra.nextCursor;
  if (page === null) return null;
  return page.nextCursor;
}

function listedOptions(
  status: BotTriggerScopeOptions["status"],
  page: ConnectorBindingOptionsResponse | null,
  extra: readonly BotTriggerScopeOption[],
): readonly BotTriggerScopeOption[] {
  if (status !== "ready" || page === null) return [];
  return uniqueOptions([...page.options, ...extra]);
}

/** First page is the shared query. Later pages stay local and drop when the key changes. */
export function useBotTriggerScopeOptions(input: {
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
  readonly scopeKind: string;
  readonly enabled: boolean;
}): BotTriggerScopeOptions {
  const viewer = useBotConnectorViewer();
  const query = useQuery(
    scopeOptionsQuery({
      viewer,
      bot: input.bot,
      provider: input.provider,
      installKey: input.installKey,
      scopeKind: input.scopeKind,
      enabled: input.enabled,
    }),
  );
  const requestKey = [
    viewer.userId ?? "",
    viewer.signIn === null ? "" : String(viewer.signIn.session),
    input.bot.taskId,
    input.bot.botOwnerKey,
    input.bot.botChatId,
    input.provider,
    input.installKey,
    input.scopeKind,
  ].join("\u0000");
  const stamp = `${requestKey}\u0000${query.dataUpdatedAt}`;
  const [extra, setExtra] = useState<ExtraOptionPages>({
    stamp,
    options: [],
    nextCursor: null,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [laterClosed, setLaterClosed] = useState(false);
  const [closedStamp, setClosedStamp] = useState(stamp);
  const requestKeyRef = useRef(requestKey);
  // A ref write during render trips react-hooks/refs. The layout effect
  // publishes the key before paint, so a late page can see this commit.
  useLayoutEffect(() => {
    requestKeyRef.current = requestKey;
  });
  if (extra.stamp !== stamp) {
    setExtra({ stamp, options: [], nextCursor: null });
    if (loadingMore) setLoadingMore(false);
  }
  if (closedStamp !== stamp) {
    setClosedStamp(stamp);
    if (laterClosed) setLaterClosed(false);
  }
  const pageClosed = laterClosed && closedStamp === stamp;
  const page = query.status === "success" ? query.data : null;
  const extraCurrent =
    extra.stamp === stamp ? extra : { stamp, options: [], nextCursor: null };
  const nextCursor = cursorOf(page, extraCurrent);
  const kind = failureKind(query.error);
  const status = scopeStatus({
    enabled: input.enabled,
    ready: viewer.ready,
    pending: query.isPending,
    kind,
    hasPage: page !== null,
    laterClosed: pageClosed,
  });
  const loadMore = async (): Promise<void> => {
    const cursor = nextCursor;
    const origin = liveSignIn(viewer.client, viewer.signIn);
    if (
      status !== "ready" ||
      cursor === null ||
      origin === null ||
      loadingMore
    ) {
      return;
    }
    const capturedKey = requestKey;
    const capturedStamp = stamp;
    setLoadingMore(true);
    try {
      const answer = await sendBotConnectorCall(
        viewer.client,
        {
          op: "options.list",
          query: {
            ...input.bot,
            provider: input.provider,
            installKey: input.installKey,
            scopeKind: input.scopeKind,
            cursor,
          },
        },
        origin,
      );
      if (requestKeyRef.current !== capturedKey) return;
      if (liveSignIn(viewer.client, viewer.signIn) === null) return;
      setExtra((currentExtra) => {
        if (currentExtra.stamp !== capturedStamp) return currentExtra;
        return {
          stamp: capturedStamp,
          options: [...currentExtra.options, ...answer.page.options],
          nextCursor: answer.page.nextCursor,
        };
      });
    } catch (error) {
      // A late page is dropped. A not_connected page closes the provider.
      if (requestKeyRef.current !== capturedKey) return;
      if (liveSignIn(viewer.client, viewer.signIn) === null) return;
      if (
        error instanceof BotConnectorSettingsError &&
        error.failure.kind === "not_connected"
      ) {
        setLaterClosed(true);
      }
    } finally {
      setLoadingMore(false);
    }
  };
  return {
    status,
    options: listedOptions(status, page, extraCurrent.options),
    hasMore: status === "ready" && nextCursor !== null,
    loadingMore,
    loadMore,
  };
}
