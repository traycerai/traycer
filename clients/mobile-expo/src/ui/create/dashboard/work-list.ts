import {
  FACTORY_ITEMS_WIDGET_LIMIT_MAX,
  type FactoryWorkItemKind,
  type FactoryWorkItemState,
  type FactoryWorkLabel,
  type WorkItemSummary,
} from "@traycer/protocol/host/factory-dashboard";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import { request } from "../creation";
import { countsWork, type Answer } from "./reads";
import { useTaskScope } from "./scope";

type Page = Answer<"host.work.items.list">;

export interface WorkListQuestion {
  readonly windowDays: number;
  readonly kinds: readonly FactoryWorkItemKind[] | null;
  readonly labels: readonly FactoryWorkLabel[] | null;
  readonly state: FactoryWorkItemState | null;
  readonly producerAgentId: string | null;
  readonly search: string | null;
}

export interface WorkList {
  /** `null` until the first page of this question. */
  readonly items: readonly WorkItemSummary[] | null;
  /**
   * The newest counts of any question: a new filter's are on their way with
   * its rows, and until then the last ones hold their places.
   */
  readonly counts: Page["counts"] | null;
  readonly reading: "first" | "next" | "again" | null;
  readonly failed: "first" | "next" | null;
  /** Reads the next page; `null` when there is none, or one is on its way. */
  readonly onMore: (() => void) | null;
  readonly refresh: () => Promise<void>;
}

interface Held {
  readonly question: string;
  readonly pages: readonly Page[];
  readonly reading: WorkList["reading"];
  readonly failed: WorkList["failed"];
}

const NO_PAGES: readonly Page[] = [];

/**
 * Every work item of the period, a page at a time, newest first. A computer
 * that cannot count by state refuses a filter, so it is asked for the plain
 * list. `null` asks nothing.
 */
export function useWorkList(question: WorkListQuestion | null): WorkList {
  const { remote, task, hub } = useTaskScope();
  const counted = countsWork(remote);
  const key = question === null ? null : JSON.stringify(question);
  const [held, setHeld] = useState<Held>({
    question: "",
    pages: NO_PAGES,
    reading: null,
    failed: null,
  });
  const [counts, setCounts] = useState<WorkList["counts"]>(null);
  const latest = useRef(key);
  const asked = useRef(question);
  useEffect(() => {
    latest.current = key;
    asked.current = question;
  });
  const read = useCallback(
    async (reading: "first" | "next" | "again", before: readonly Page[]) => {
      const wanted = asked.current;
      if (wanted === null || key === null) return;
      const { kinds, labels } = wanted;
      const kept = reading === "next" ? before : NO_PAGES;
      setHeld({ question: key, pages: before, reading, failed: null });
      const page = await request(remote, "host.work.items.list", {
        epicId: task.id,
        timezone: getViewerTimeZone(),
        windowDays: wanted.windowDays,
        kinds: kinds === null ? null : [...kinds],
        labels: labels === null ? null : [...labels],
        limit: FACTORY_ITEMS_WIDGET_LIMIT_MAX,
        cursor: kept.at(-1)?.nextCursor ?? null,
        // As the tiles count; an older computer knows only the last change.
        basis: counted ? "delivered" : "updated",
        state: counted ? wanted.state : null,
        producerAgentId: counted ? wanted.producerAgentId : null,
        search: counted ? wanted.search : null,
      }).catch(() => null);
      if (latest.current !== key) return;
      setHeld({
        question: key,
        pages: page === null ? before : [...kept, page],
        reading: null,
        failed: page !== null ? null : before.length === 0 ? "first" : "next",
      });
      if (page !== null) setCounts(page.counts ?? null);
    },
    [counted, key, remote, task.id],
  );
  useEffect(() => {
    if (key !== null) void read("first", NO_PAGES);
    return () => {
      latest.current = null;
    };
  }, [key, read]);
  const pages = held.question === key ? held.pages : NO_PAGES;
  const refresh = useCallback(() => read("again", pages), [pages, read]);
  useEffect(() => hub.join(refresh), [hub, refresh]);
  const items = useMemo(() => joined(pages), [pages]);
  const idle = held.question === key && held.reading === null;
  const hasMore = (pages.at(-1)?.nextCursor ?? null) !== null;
  return {
    items: pages.length === 0 ? null : items,
    counts,
    reading: held.question === key ? held.reading : "first",
    failed: held.question === key ? held.failed : null,
    onMore: idle && hasMore ? () => void read("next", pages) : null,
    refresh,
  };
}

/**
 * An item delivered or changed between two reads can be on both pages. It keeps
 * its first place and its newest state.
 */
function joined(pages: readonly Page[]): readonly WorkItemSummary[] {
  const items = new Map<string, WorkItemSummary>();
  for (const page of pages)
    for (const item of page.items) items.set(item.itemId, item);
  return [...items.values()];
}
