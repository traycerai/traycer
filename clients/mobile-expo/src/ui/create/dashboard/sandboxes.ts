import type { HostSandboxUsageSummaryResponse } from "@traycer/protocol/host/usage-analytics/schemas";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  readableSummary,
  type SandboxUsageRow,
  type TaskSandboxView,
} from "@/hooks/usage-analytics/use-task-sandbox-view";
import type { DashboardPeriodRange } from "@/lib/factory-dashboard/dashboard-period";
import type { DashboardWidgetOf } from "@/lib/factory-dashboard/dashboard-tabs";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { useSandboxNames } from "../../task/live";
import { request } from "../creation";
import { useTaskScope } from "./scope";

type Page = HostSandboxUsageSummaryResponse;

export interface SandboxPaging {
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly failed: boolean;
  readonly onMore: () => void;
}

export interface Sandboxes {
  /** `null` while nothing is known to be charged. */
  readonly view: TaskSandboxView | null;
  /** Why there is no view to draw. */
  readonly without: "loading" | "unavailable" | "no charges";
  /** The rows are by charge, though time awake was asked for. */
  readonly byChargeInstead: boolean;
  readonly paging: SandboxPaging;
}

interface Pages {
  readonly question: string;
  readonly pages: readonly Page[];
  readonly state: "reading" | "ready" | "failed";
}

const NO_PAGES: readonly Page[] = [];

/** The tab's sandbox charges, a page at a time, dearest or longest first. */
export function useSandboxes(
  { limit, sortBy }: DashboardWidgetOf<"sandboxes">["query"],
  range: DashboardPeriodRange,
): Sandboxes {
  const { computer, remote, task, hub } = useTaskScope();
  const names = useSandboxNames(computer);
  const version = remote.unaryVersion("host.usage.sandboxSummary");
  // A computer that orders by charge alone is not asked for another order.
  const order = version !== null && version.major >= 2 ? sortBy : "charge";
  const { windowDays } = range;
  const question = `${String(windowDays)}/${order}/${String(limit)}`;
  const [held, setHeld] = useState<Pages>({
    question,
    pages: NO_PAGES,
    state: "reading",
  });
  const current = useRef(question);
  const read = useCallback(
    async (before: readonly Page[]) => {
      const cursor = before.at(-1)?.nextCursor ?? null;
      setHeld({ question, pages: before, state: "reading" });
      const page = await request(remote, "host.usage.sandboxSummary", {
        epicId: task.id,
        owner: null,
        timezone: getViewerTimeZone(),
        windowDays,
        page: { limit, cursor, sortBy: order },
        sandboxId: null,
      }).catch(() => null);
      if (current.current !== question) return;
      const failed =
        page === null || (before.length > 0 && page.coverage === "unavailable");
      setHeld({
        question,
        pages: failed ? before : [...before, page],
        state: failed ? "failed" : "ready",
      });
    },
    [limit, order, question, remote, task.id, windowDays],
  );
  const supported = version !== null;
  useEffect(() => {
    if (!supported) return;
    current.current = question;
    void read(NO_PAGES);
    const leave = hub.join(() => read(NO_PAGES));
    return () => {
      leave();
      current.current = "";
    };
  }, [hub, question, read, supported]);

  const pages = held.question === question ? held.pages : NO_PAGES;
  const loading =
    held.question !== question ||
    (held.state === "reading" && pages.length === 0);
  const last = pages.at(-1) ?? null;
  const summary = readableSummary(last);
  const rows = useMemo(
    () =>
      pages.flatMap((page) =>
        page.sandboxes.map((entry): SandboxUsageRow => {
          const name = names.get(entry.sandboxId);
          return {
            sandboxId: entry.sandboxId,
            name,
            report: entry,
            selectable: name !== undefined,
          };
        }),
      ),
    [names, pages],
  );
  const catchingUp = summary?.coverage === "partial";
  const hasMore = last !== null && last.nextCursor !== null;
  const nothing = rows.length === 0 && !catchingUp && !hasMore;
  return {
    view: nothing
      ? null
      : {
          rows,
          loading,
          unavailable: summary === null,
          catchingUp,
          empty: rows.length === 0 && !hasMore,
          chargedMc: pages.at(0)?.totals?.settledAmountMc ?? null,
        },
    without: loading
      ? "loading"
      : summary === null
        ? "unavailable"
        : "no charges",
    byChargeInstead: sortBy === "awake" && last?.sortedBy === "charge",
    paging: {
      hasMore,
      loadingMore: held.state === "reading" && pages.length > 0,
      failed: held.state === "failed" && pages.length > 0,
      onMore: () => void read(pages),
    },
  };
}
