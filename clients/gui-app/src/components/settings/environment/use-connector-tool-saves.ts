import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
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
import { useHandOverAwaitingBoth } from "@/hooks/environment/use-environment-cloud";
import { toastFromHostError, toastSaveFailure } from "@/lib/host-error-toast";
import { useHostBinding } from "@/lib/host";
import {
  dismissToolUndo,
  prepareToolUndo,
  type ToolUndo,
} from "./connector-tool-undo";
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
  readonly undo: ToolUndo | null;
  readonly origin: EnvironmentCloud;
  readonly saved: Item;
  readonly desired: McpToolToggles;
  readonly writing: boolean;
  // Successive presses share the last accepted read even across panel mounts.
  readonly applied: { latest: Promise<void> | null };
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

function preferPending(pending: Save, item: Item): boolean {
  return pending.writing || pending.saved.revision > item.revision;
}

function reportToolSave(
  feedback: Feedback,
  result: EnvironmentConfigurationItemWriteResponse,
  revision: number | null,
): void {
  const issue = configurationWriteIssue(result);
  if (feedback.pageCurrent() && (revision !== null || issue !== null))
    feedback.onIssue(issue);
  else if (revision === null) toastSaveFailure(result, MCP_ITEM_SAVE_FAILED);
}

export function useConnectorToolSaves(
  row: Feedback & {
    readonly name: string;
    readonly server: EnvironmentMcpServer;
    readonly canEdit: boolean;
  },
) {
  const { server } = row;
  const { queries, environmentId, viewerId, key, saves } = useToolSaves(server);
  const auth = useHostBinding()?.auth;
  const serverBusy = useServerWritePending(environmentId, server.serverId);
  const canEdit = row.canEdit && !serverBusy;
  const sending = useRef<Save | null>(null);
  const handOver = useHandOverAwaitingBoth();
  const put = useMcpServerItemPut({
    // Start each read on acceptance. Only settle waits, so another press
    // can send the next revision while the computer is still applying it.
    handOver: (id) => {
      const read = handOver(id);
      if (sending.current) sending.current.applied.latest = read;
    },
    errorMessage: null,
    takeOrigin: () => sending.current?.origin ?? null,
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
      undo: null,
      origin,
      feedback,
      saved: left,
      desired: left.toolToggles,
      writing: false,
      applied: sent.applied,
    };
    set(settling);
    const applied = sent.applied.latest;
    await queries.cancelQueries({ queryKey, exact: true, type: "inactive" });
    await Promise.all([
      applied,
      joinActiveConnectorReads(queries, environmentId, viewerId, false),
    ]);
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
      sending.current = sent;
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
      if (result !== null && sent.origin.onOriginSignIn())
        reportToolSave(latest.feedback, result, revision);
      if (
        revision !== null &&
        latest !== sent &&
        sent.origin.onOriginSignIn()
      ) {
        sent = { ...latest, saved: left };
        set(sent);
        continue;
      }
      const restore = (before: McpToolToggles): void => {
        // Undo is a new press against the accepted revision, even if a newer
        // list is showing. A teammate's intervening edit must win.
        const inverse: Save = {
          ...sent,
          saved: left,
          desired: before,
          undo: null,
        };
        set(inverse);
        void send(inverse, environmentId);
      };
      latest.undo?.(revision === null ? null : restore);
      return settle(sent, left, environmentId);
    }
  };

  const change = (
    edit: (toggles: McpToolToggles) => McpToolToggles,
    bulk: boolean | null,
  ): void => {
    if (
      !canEdit ||
      !server.item ||
      environmentId === null ||
      !auth ||
      !row.pageCurrent()
    )
      return;
    const previous = current(saves.getState());
    const saved =
      previous && preferPending(previous, server.item)
        ? previous.saved
        : server.item;
    const { origin: pressed, applied } = previous ?? {
      origin: auth.environmentCloud(),
      applied: { latest: null },
    };
    if (!pressed.onOriginSignIn()) return;
    const before = previous?.writing ? previous.desired : saved.toolToggles;
    dismissToolUndo(server.serverId);
    const save: Save = {
      undo:
        bulk !== null
          ? prepareToolUndo({
              serverId: server.serverId,
              name: row.name,
              enabled: bulk,
              auth,
              origin: pressed,
              before,
            })
          : null,
      feedback: { onIssue: row.onIssue, pageCurrent: row.pageCurrent },
      origin: pressed,
      saved,
      desired: edit(before),
      writing: true,
      applied,
    };
    set(save);
    if (!previous?.writing) void send(save, environmentId);
  };
  const shown =
    pending && server.item && preferPending(pending, server.item)
      ? { ...server, item: { ...pending.saved, toolToggles: pending.desired } }
      : server;
  return { shown, change, canEdit, saving: pending !== undefined };
}
