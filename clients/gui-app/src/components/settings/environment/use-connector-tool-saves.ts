import { useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createStore, useStore, type StoreApi } from "zustand";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useSignInLifetime } from "@/hooks/auth/use-verified-session";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { refreshReadsAfterItemWrite } from "@/hooks/environment/revision-rereads";
import {
  configurationMcpServersKey,
  MCP_ITEM_SAVE_FAILED,
  MCP_SERVER_READS,
  useMcpServerItemPut,
  type EnvironmentMcpServer,
} from "@/hooks/environment/team/use-mcp-servers";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { toastFromHostError, toastSaveFailure } from "@/lib/host-error-toast";
import { answersShown } from "@/lib/query/answers-shown";
import { useConfigurationEnvironmentId } from "./configuration-source";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { mcpItemValue, type McpToolToggles } from "./mcp-servers-model";
import {
  joinActiveConnectorReads,
  useServerWritePending,
} from "./use-server-writes";

type Item = NonNullable<EnvironmentMcpServer["item"]>;

interface Feedback {
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly pageCurrent: () => boolean;
}

interface Save {
  readonly feedback: Feedback;
  readonly origin: EnvironmentCloud;
  readonly saved: Item;
  readonly desired: McpToolToggles;
  readonly writing: boolean;
}

type Saves = ReadonlyMap<string, Save>;

// Like model routing, only the work in progress lives past Settings. Closing
// drops the subscriber, never the continuation which sends the next revision.
const byClient = new WeakMap<QueryClient, StoreApi<Saves>>();

function toolSavesFor(queries: QueryClient): StoreApi<Saves> {
  const existing = byClient.get(queries);
  if (existing) return existing;
  const saves = createStore<Saves>(() => new Map());
  byClient.set(queries, saves);
  return saves;
}

function useToolSaves(server: EnvironmentMcpServer) {
  const queries = useQueryClient();
  const environmentId = useConfigurationEnvironmentId();
  const viewerId = useCloudChatViewerId();
  const signIn = useSignInLifetime();
  const key = JSON.stringify([
    signIn,
    viewerId,
    environmentId,
    server.serverId,
    server.item?.key,
  ]);
  return {
    queries,
    environmentId,
    viewerId,
    key,
    saves: toolSavesFor(queries),
  };
}

export function useSavingConnectorTools(server: EnvironmentMcpServer): boolean {
  const { key, saves } = useToolSaves(server);
  return useStore(
    saves,
    (all) => all.get(key)?.origin.onOriginSignIn() === true,
  );
}

export function useConnectorToolSaves(
  row: Feedback & {
    readonly server: EnvironmentMcpServer;
    readonly canEdit: boolean;
  },
) {
  const { server } = row;
  const { queries, environmentId, viewerId, key, saves } = useToolSaves(server);
  const source = useEnvironmentCloud();
  const serverBusy = useServerWritePending(environmentId, server.serverId);
  const canEdit = row.canEdit && !serverBusy;
  const origin = useRef<EnvironmentCloud | null>(null);
  const put = useMcpServerItemPut({
    errorMessage: null,
    takeOrigin: () => origin.current,
  });
  const current = (all: Saves): Save | undefined => {
    const save = all.get(key);
    return save?.origin.onOriginSignIn() ? save : undefined;
  };
  const pending = useStore(saves, current);
  const set = (save: Save): void =>
    saves.setState(new Map(saves.getState()).set(key, save), true);

  const settle = async (
    sent: Save,
    left: Item,
    environmentId: string,
  ): Promise<void> => {
    const { origin, feedback } = sent;
    const queryKey = configurationMcpServersKey(environmentId, viewerId);
    // A press during the reread starts immediately and owns cleanup.
    const settling = {
      origin,
      feedback,
      saved: left,
      desired: left.toolToggles,
      writing: false,
    };
    set(settling);
    await queries.cancelQueries({ queryKey, exact: true, type: "inactive" });
    await joinActiveConnectorReads(queries, environmentId, viewerId, false);
    if (saves.getState().get(key) !== settling) return;
    if (origin.onOriginSignIn()) {
      // An inactive list, or a late older answer, may still predate our
      // last accepted write. Never replace a newer row or recreate one.
      const rows =
        queries.getQueryData<readonly ConfigurationConnectorServer[]>(queryKey);
      const old = rows?.find((entry) => entry.serverId === server.serverId);
      if (old?.item?.key === left.key && old.item.revision < left.revision) {
        queries.setQueryData(
          queryKey,
          rows?.map((entry) =>
            entry === old ? { ...entry, item: left } : entry,
          ),
        );
        // setQueryData marks the list fresh, but a closed page still owes a read.
        await queries.invalidateQueries({
          queryKey,
          exact: true,
          type: "inactive",
          refetchType: "none",
        });
        await answersShown();
      }
    }
    if (saves.getState().get(key) === settling) {
      const rest = new Map(saves.getState());
      rest.delete(key);
      saves.setState(rest, true);
    }
  };

  const send = async (first: Save, environmentId: string): Promise<void> => {
    let sent = first;
    while (sent.origin.onOriginSignIn()) {
      const { saved, desired } = sent;
      origin.current = sent.origin;
      const result = await put
        .mutateAsync({
          environmentId,
          kind: "mcp_server",
          key: saved.key,
          os: null,
          value: mcpItemValue(server, desired, saved.offFor),
          revision: saved.revision,
          from: null,
        })
        .catch((error: HostRpcError) => {
          // A lost answer may still have committed. Never replay it.
          void refreshReadsAfterItemWrite(
            queries,
            environmentId,
            false,
            MCP_SERVER_READS,
          );
          if (sent.feedback.pageCurrent())
            toastFromHostError(error, MCP_ITEM_SAVE_FAILED);
          else if (sent.origin.onOriginSignIn())
            toastSaveFailure(error, MCP_ITEM_SAVE_FAILED);
          return null;
        });
      const latest = saves.getState().get(key);
      if (latest?.origin !== sent.origin) return;
      const revision = result?.outcome === "saved" ? result.revision : null;
      const left =
        revision !== null
          ? { ...saved, toolToggles: desired, revision }
          : saved;
      if (result !== null && sent.origin.onOriginSignIn()) {
        const issue = configurationWriteIssue(result);
        if (
          latest.feedback.pageCurrent() &&
          (revision !== null || issue !== null)
        )
          latest.feedback.onIssue(issue);
        else if (revision === null)
          toastSaveFailure(result, MCP_ITEM_SAVE_FAILED);
      }
      if (
        revision !== null &&
        latest !== sent &&
        sent.origin.onOriginSignIn()
      ) {
        sent = { ...latest, saved: left };
        set(sent);
        continue;
      }
      return settle(sent, left, environmentId);
    }
  };

  const change = (edit: (toggles: McpToolToggles) => McpToolToggles): void => {
    if (
      !canEdit ||
      !server.item ||
      environmentId === null ||
      !source ||
      !row.pageCurrent()
    )
      return;
    const previous = current(saves.getState());
    const saved =
      previous &&
      (previous.writing || previous.saved.revision > server.item.revision)
        ? previous.saved
        : server.item;
    const save: Save = {
      feedback: { onIssue: row.onIssue, pageCurrent: row.pageCurrent },
      origin: previous?.origin ?? source(),
      saved,
      desired: edit(previous?.writing ? previous.desired : saved.toolToggles),
      writing: true,
    };
    if (!save.origin.onOriginSignIn()) return;
    set(save);
    if (!previous?.writing) void send(save, environmentId);
  };
  const shown =
    pending &&
    server.item &&
    (pending.writing || pending.saved.revision > server.item.revision)
      ? { ...server, item: { ...pending.saved, toolToggles: pending.desired } }
      : server;
  return { shown, change, canEdit };
}
