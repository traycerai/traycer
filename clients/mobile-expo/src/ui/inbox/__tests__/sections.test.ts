import { ALL_NOTIFICATION_CATEGORIES } from "@/lib/notifications/notification-category";
import { ALL_NOTIFICATION_SEVERITIES } from "@/lib/notifications/notification-severity";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { expect, it } from "vitest";
import { isFiltered, noticeSections, type NoticeFilters } from "../sections";

const now = new Date(2026, 5, 15, 12, 0).getTime();
const todayStart = new Date(2026, 5, 15).getTime();
const yesterdayStart = new Date(2026, 5, 14).getTime();

const all: NoticeFilters = {
  unreadOnly: false,
  severities: ALL_NOTIFICATION_SEVERITIES,
  categories: ALL_NOTIFICATION_CATEGORIES,
};

function row(
  feedId: string,
  overrides: Partial<MergedNotificationRow>,
): MergedNotificationRow {
  return {
    feedId,
    source: "host",
    sourceId: feedId,
    createdAt: now,
    readAt: null,
    title: feedId,
    body: "",
    payload: null,
    hostKind: null,
    appLocalKind: null,
    outcome: null,
    resolvedAt: null,
    sourceRef: null,
    originHostId: null,
    severity: "info",
    category: "task",
    ...overrides,
  };
}

function shape(sections: ReturnType<typeof noticeSections>) {
  return sections.map((section) => [
    section.title,
    section.data.map((item) => item.feedId),
  ]);
}

it("puts attention first and splits the rest at local midnight", () => {
  const recent = [
    row("midnight", { createdAt: todayStart }),
    row("before-midnight", { createdAt: todayStart - 1 }),
    row("yesterday-start", { createdAt: yesterdayStart }),
    row("older", { createdAt: yesterdayStart - 1 }),
  ];
  const attention = [row("waiting", { createdAt: yesterdayStart - 1 })];
  expect(shape(noticeSections(attention, recent, all, now))).toEqual([
    ["Needs attention", ["waiting"]],
    ["Today", ["midnight"]],
    ["Yesterday", ["before-midnight", "yesterday-start"]],
    ["Earlier", ["older"]],
  ]);
});

it.each<[string, NoticeFilters]>([
  ["unread only", { ...all, unreadOnly: true }],
  ["severity", { ...all, severities: new Set(["info"]) }],
  ["category", { ...all, categories: new Set(["task"]) }],
])(
  "filters attention and recent by %s and drops emptied groups",
  (_, filters) => {
    const hidden = {
      readAt: filters.unreadOnly ? now : null,
      severity: filters.severities.size === 1 ? "failure" : "info",
      category: filters.categories.size === 1 ? "system" : "task",
    } as const;
    const sections = noticeSections(
      [row("hidden-attention", hidden)],
      [
        row("shown", {}),
        row("hidden-old", { ...hidden, createdAt: yesterdayStart - 1 }),
      ],
      filters,
      now,
    );
    expect(shape(sections)).toEqual([["Today", ["shown"]]]);
    expect(isFiltered(filters)).toBe(true);
  },
);

it("is not filtered with everything on", () => {
  expect(isFiltered(all)).toBe(false);
});
