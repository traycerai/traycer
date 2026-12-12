import { useLayoutEffect, useRef, useState } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import type {
  ConnectorBindingOptionsResponse,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import {
  BotConnectorSettingsError,
  retryBotConnectorRead,
  sendBotConnectorCall,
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
  const { client, userId } = viewer;
  return queryOptions<ConnectorBindingOptionsResponse>({
    queryKey: botConnectorQueryKeys.options(client, userId, bot, {
      provider,
      installKey,
      scopeKind,
    }),
    meta: signInReadMeta(userId, null),
    queryFn: async () =>
      (
        await sendBotConnectorCall(
          client,
          {
            op: "options.list",
            query: { ...bot, provider, installKey, scopeKind },
          },
          null,
        )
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
}): BotTriggerScopeOptions["status"] {
  if (!input.enabled || !input.ready) return "closed";
  if (input.pending) return "loading";
  if (input.kind === "not_connected") return "not_connected";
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
  const viewerRef = useRef(viewer);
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
  const requestKeyRef = useRef(requestKey);
  // A ref write during render trips react-hooks/refs. The layout effect
  // publishes both before paint, so a click and an in-flight page see this commit.
  useLayoutEffect(() => {
    viewerRef.current = viewer;
    requestKeyRef.current = requestKey;
  });
  if (extra.stamp !== stamp) {
    setExtra({ stamp, options: [], nextCursor: null });
    if (loadingMore) setLoadingMore(false);
  }
  const page = query.status === "success" ? query.data : null;
  const extraCurrent =
    extra.stamp === stamp ? extra : { stamp, options: [], nextCursor: null };
  const nextCursor = cursorOf(page, extraCurrent);
  const kind = query.isError ? failureKind(query.error) : null;
  const status = scopeStatus({
    enabled: input.enabled,
    ready: viewer.ready,
    pending: query.isPending,
    kind,
    hasPage: page !== null,
  });
  const loadMore = async (): Promise<void> => {
    const cursor = nextCursor;
    const current = viewerRef.current;
    if (
      status !== "ready" ||
      cursor === null ||
      !current.ready ||
      loadingMore
    ) {
      return;
    }
    const capturedKey = requestKeyRef.current;
    const capturedStamp = stamp;
    setLoadingMore(true);
    try {
      const answer = await sendBotConnectorCall(
        current.client,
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
        null,
      );
      if (requestKeyRef.current !== capturedKey) return;
      setExtra((currentExtra) => {
        if (currentExtra.stamp !== capturedStamp) return currentExtra;
        return {
          stamp: capturedStamp,
          options: [...currentExtra.options, ...answer.page.options],
          nextCursor: answer.page.nextCursor,
        };
      });
    } catch {
      // A late or refused page is dropped. The first page stays as it was.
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
