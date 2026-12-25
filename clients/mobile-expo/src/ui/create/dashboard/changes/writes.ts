import {
  FACTORY_DASHBOARD_TABS_MAX,
  FACTORY_DASHBOARD_WIDGETS_MAX,
  type FactoryDashboardPersonEdit,
  type FactoryDashboardRefusal,
  type FactoryDashboardRequest,
  type FactoryDashboardRequestAbout,
  type FactoryDashboardTab,
  type FactoryDashboardV2,
  type HostFactoryDashboardWriteResponse,
} from "@traycer/protocol/host/factory-dashboard";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChartEdit } from "@/lib/factory-dashboard/dashboard-chart-edits";
import { haptic, toast } from "../../../parts";
import { failureText, Refusal } from "../../../task/writes";
import { request } from "../../creation";
import { dashboards } from "../reads";
import { useTaskScope } from "../scope";

/** What ends a request or answers its preview. */
export type RequestAnswer = "cancel" | "keep" | "discard";

/**
 * Everything a person writes to the dashboard: one write at a time, claimed at
 * the press. A press while another is on its way does nothing. Those that
 * answer `false` or `null` have said why in a toast.
 */
export interface DashboardWrites {
  /** The write on its way, by its key; `null` when none is. */
  readonly holder: string | null;
  /** The person's own edits on their way, for the tab row to show already. */
  readonly pending: readonly FactoryDashboardPersonEdit[];
  readonly moveTab: (tabId: string, index: number) => Promise<boolean>;
  readonly removeTab: (tabId: string) => Promise<boolean>;
  readonly resetTab: (tabId: string) => Promise<boolean>;
  readonly editCharts: (change: ChartEdit) => Promise<boolean>;
  readonly undo: (changeSetId: string) => Promise<boolean>;
  readonly answer: (
    action: RequestAnswer,
    requestId: string,
  ) => Promise<boolean>;
  readonly create: (made: {
    readonly about: FactoryDashboardRequestAbout;
    readonly note: string;
    readonly agentId: string | null;
  }) => Promise<FactoryDashboardRequest | null>;
  /** These throw what to say, for the sheet they are asked from. */
  readonly renameTab: (tabId: string, title: string) => Promise<void>;
  readonly resetAll: () => Promise<void>;
}

export function answerKey(action: RequestAnswer, requestId: string): string {
  return `${action} ${requestId}`;
}

export function undoKey(changeSetId: string): string {
  return `undo ${changeSetId}`;
}

export const CREATE_KEY = "create";

const NO_EDITS: readonly FactoryDashboardPersonEdit[] = [];
const CHANGED_MEANWHILE = "The dashboard changed in the meantime. Try again.";
const EDIT_FAILED = "Couldn't change the dashboard.";
const RESET_FAILED = "Couldn't reset the dashboard.";
const REQUEST_FAILED: Readonly<Record<"create" | RequestAnswer, string>> = {
  create: "Couldn't create the request.",
  cancel: "Couldn't cancel the request.",
  keep: "Couldn't keep this change.",
  discard: "Couldn't discard the preview.",
};

interface Write<Response> {
  readonly key: string;
  /** Drawn while the write is on its way. */
  readonly shown: readonly FactoryDashboardPersonEdit[];
  readonly send: (operationId: string) => Promise<Response>;
  readonly stale: string;
  readonly failed: string;
}

export function useDashboardWrites(
  dashboard: FactoryDashboardV2,
  refresh: () => Promise<void>,
): DashboardWrites {
  const { remote, task } = useTaskScope();
  const [holder, setHolder] = useState<string | null>(null);
  const [pending, setPending] = useState(NO_EDITS);
  const taken = useRef(false);
  // A sheet can stand over the dashboard while an agent changes it.
  const latest = useRef(dashboard);
  useLayoutEffect(() => {
    latest.current = dashboard;
  }, [dashboard]);
  const writes = useMemo((): Omit<DashboardWrites, "holder" | "pending"> => {
    const epicId = task.id;

    /** `null` while another write is on its way. Throws what to say. */
    async function write<
      Response extends Pick<
        HostFactoryDashboardWriteResponse,
        "outcome" | "refusal" | "dashboard"
      >,
    >({
      key,
      shown,
      send,
      stale,
      failed,
    }: Write<Response>): Promise<Response | null> {
      if (taken.current) return null;
      taken.current = true;
      setHolder(key);
      setPending(shown);
      try {
        const response = await send(globalThis.crypto.randomUUID());
        dashboards.put(remote, { epicId }, response.dashboard);
        if (response.outcome === "stale") throw new Refusal(stale);
        if (response.refusal !== null)
          throw new Refusal(refusalText(response.refusal));
        return response;
      } catch (error) {
        if (error instanceof Refusal) throw error;
        // It can have been saved though its answer did not come.
        void refresh();
        throw new Refusal(failureText(error, failed));
      } finally {
        taken.current = false;
        setHolder(null);
        setPending(NO_EDITS);
      }
    }

    /** The same, saying in a toast why it was not saved. */
    async function press<Response extends HostFactoryDashboardWriteResponse>(
      made: Write<Response>,
    ): Promise<Response | null> {
      try {
        const response = await write(made);
        if (response !== null) haptic("success");
        return response;
      } catch (error) {
        toast({ tone: "error", message: failureText(error, made.failed) });
        return null;
      }
    }

    function savedTab(tabId: string): FactoryDashboardTab | undefined {
      return latest.current.tabs.find((tab) => tab.tabId === tabId);
    }

    function tabEdit(
      tabId: string,
      edit: FactoryDashboardPersonEdit,
    ): Write<HostFactoryDashboardWriteResponse> {
      return {
        key: "edit",
        shown: [edit],
        send: (operationId) => {
          const tab = savedTab(tabId);
          if (tab === undefined)
            throw new Refusal(refusalText({ rule: "tab_missing", tabId }));
          return request(remote, "host.factory.dashboard.edit", {
            epicId,
            operationId,
            versions: {
              layout: latest.current.layoutVersion,
              tabs: { [tabId]: tab.version },
            },
            edits: [edit],
          });
        },
        stale: CHANGED_MEANWHILE,
        failed: EDIT_FAILED,
      };
    }

    async function inSheet(
      made: Write<HostFactoryDashboardWriteResponse>,
    ): Promise<void> {
      if ((await write(made)) === null)
        throw new Refusal("Another change is still being saved. Try again.");
    }

    return {
      moveTab: async (tabId, index) =>
        (await press(tabEdit(tabId, { op: "moveTab", tabId, index }))) !== null,
      removeTab: async (tabId) =>
        (await press(tabEdit(tabId, { op: "removeTab", tabId }))) !== null,
      renameTab: async (tabId, title) => {
        const name = title.toLowerCase();
        const named = latest.current.tabs.some(
          (tab) => tab.tabId !== tabId && tab.title.toLowerCase() === name,
        );
        if (named) throw new Refusal("Another tab has this name.");
        await inSheet(tabEdit(tabId, { op: "renameTab", tabId, title }));
      },
      resetTab: async (tabId) => {
        const tab = savedTab(tabId);
        if (tab === undefined) return false;
        const answer = await press({
          key: "reset",
          shown: NO_EDITS,
          send: (operationId) =>
            request(remote, "host.factory.dashboard.reset", {
              epicId,
              operationId,
              versions: { layout: null, tabs: { [tabId]: tab.version } },
              tabId,
              widgetIds: null,
            }),
          stale: CHANGED_MEANWHILE,
          failed: RESET_FAILED,
        });
        return answer !== null;
      },
      resetAll: () =>
        inSheet({
          key: "reset",
          shown: NO_EDITS,
          send: (operationId) =>
            request(remote, "host.factory.dashboard.reset", {
              epicId,
              operationId,
              versions: {
                layout: latest.current.layoutVersion,
                tabs: Object.fromEntries(
                  latest.current.tabs.map((tab) => [tab.tabId, tab.version]),
                ),
              },
              tabId: null,
              widgetIds: null,
            }),
          stale: CHANGED_MEANWHILE,
          failed: RESET_FAILED,
        }),
      editCharts: async ({ tab, edits }) => {
        const answer = await press({
          key: "edit",
          shown: NO_EDITS,
          send: (operationId) =>
            request(remote, "host.factory.dashboard.edit", {
              epicId,
              operationId,
              versions: { layout: null, tabs: { [tab.tabId]: tab.version } },
              edits: [...edits],
            }),
          stale: CHANGED_MEANWHILE,
          failed: EDIT_FAILED,
        });
        return answer !== null;
      },
      undo: async (changeSetId) => {
        const answer = await press({
          key: undoKey(changeSetId),
          shown: NO_EDITS,
          send: (operationId) =>
            request(remote, "host.factory.dashboard.undo", {
              epicId,
              changeSetId,
              operationId,
            }),
          stale: "The dashboard changed since, so this can't be undone.",
          failed: "Couldn't undo this change.",
        });
        return answer !== null;
      },
      answer: async (action, requestId) => {
        const answer = await press({
          key: answerKey(action, requestId),
          shown: NO_EDITS,
          send: (operationId) =>
            request(remote, "host.factory.dashboard.request", {
              action,
              epicId,
              operationId,
              requestId,
            }),
          stale: "The dashboard changed since this preview was made.",
          failed: REQUEST_FAILED[action],
        });
        return answer !== null;
      },
      create: async (made) => {
        const answer = await press({
          key: CREATE_KEY,
          shown: NO_EDITS,
          send: (operationId) =>
            request(remote, "host.factory.dashboard.request", {
              action: "create",
              epicId,
              operationId,
              ...made,
            }),
          stale: "The dashboard changed since this preview was made.",
          failed: REQUEST_FAILED.create,
        });
        return answer?.request ?? null;
      },
    };
  }, [refresh, remote, task.id]);
  return useMemo(
    () => ({ ...writes, holder, pending }),
    [holder, pending, writes],
  );
}

function refusalText(refusal: FactoryDashboardRefusal): string {
  switch (refusal.rule) {
    case "too_many_tabs":
      return `A task can have up to ${String(FACTORY_DASHBOARD_TABS_MAX)} tabs.`;
    case "too_many_widgets":
      return `A tab can have up to ${String(FACTORY_DASHBOARD_WIDGETS_MAX)} charts.`;
    case "last_tab":
      return "The last tab can't be removed.";
    case "title_taken":
      return "Another tab already has this name.";
    case "tab_missing":
      return "This tab was removed.";
    case "tab_exists":
      return "This tab is already on the dashboard.";
    case "preview_waiting":
      return "This tab has a preview waiting. Keep or discard it first.";
    case "not_built_in":
      return "Only Overview, Work and Usage can be reset.";
  }
}
