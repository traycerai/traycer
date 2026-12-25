import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryDashboardRequest,
  FactoryDashboardRequestAbout,
} from "@traycer/protocol/host/factory-dashboard";
import {
  useFactoryDashboardEditMutation,
  useFactoryDashboardRequestMutation,
  useFactoryDashboardUndoMutation,
} from "@/hooks/factory-dashboard/use-factory-dashboard-write-mutations";
import { useWriteSlot } from "@/hooks/use-write-slot";
import type { ChartEdit } from "@/lib/factory-dashboard/dashboard-chart-edits";
import type { HostRpcRegistry } from "@/lib/host";

/** What ends a request or answers its preview. */
export type RequestAnswer = "cancel" | "keep" | "discard";

/**
 * Everything a person writes from the form, the bars, the notice and a
 * chart's menu: one write at a time, claimed at the press. Each answers
 * whether it was saved; a failure has already said so.
 */
export interface DashboardChangeWrites {
  /** The write on its way, as `writeKey` names it; `null` when none is. */
  readonly holder: string | null;
  /** The new request, or `null` when none was made. */
  readonly create: (input: {
    readonly about: FactoryDashboardRequestAbout;
    readonly note: string;
    readonly agentId: string | null;
  }) => Promise<FactoryDashboardRequest | null>;
  readonly answer: (
    action: RequestAnswer,
    requestId: string,
  ) => Promise<boolean>;
  readonly undo: (changeSetId: string) => Promise<boolean>;
  readonly editCharts: (change: ChartEdit) => Promise<boolean>;
}

export function answerKey(action: RequestAnswer, requestId: string): string {
  return `${action} ${requestId}`;
}

export function undoKey(changeSetId: string): string {
  return `undo ${changeSetId}`;
}

export function useDashboardChangeWrites(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
}): DashboardChangeWrites {
  const { client, epicId } = input;
  const { holder, take } = useWriteSlot<string>();
  const request = useFactoryDashboardRequestMutation(client);
  const undo = useFactoryDashboardUndoMutation(client);
  const edit = useFactoryDashboardEditMutation(client);
  const once = async <Answer>(
    key: string,
    send: (operationId: string) => Promise<Answer>,
  ): Promise<Answer | null> => {
    const release = take(key);
    if (release === null) return null;
    try {
      return await send(crypto.randomUUID());
    } catch {
      return null;
    } finally {
      release();
    }
  };
  return {
    holder,
    create: async (created) => {
      const answer = await once("create", (operationId) =>
        request.mutateAsync({
          action: "create",
          epicId,
          operationId,
          ...created,
        }),
      );
      return isSaved(answer) ? answer.request : null;
    },
    answer: async (action, requestId) =>
      isSaved(
        await once(answerKey(action, requestId), (operationId) =>
          request.mutateAsync({ action, epicId, operationId, requestId }),
        ),
      ),
    undo: async (changeSetId) =>
      isSaved(
        await once(undoKey(changeSetId), (operationId) =>
          undo.mutateAsync({ epicId, changeSetId, operationId }),
        ),
      ),
    editCharts: async ({ edits, tab }) =>
      isSaved(
        await once("edit", (operationId) =>
          edit.mutateAsync({
            epicId,
            operationId,
            versions: { layout: null, tabs: { [tab.tabId]: tab.version } },
            edits: [...edits],
          }),
        ),
      ),
  };
}

function isSaved<Answer extends { readonly outcome: string }>(
  answer: Answer | null,
): answer is Answer {
  return (
    answer !== null &&
    (answer.outcome === "applied" || answer.outcome === "replayed")
  );
}
