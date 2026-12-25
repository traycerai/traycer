import {
  ARTIFACT_SORT_FIELDS,
  DEFAULT_SORT_MODE,
  isDefaultSort,
  SORT_DIRECTION,
  SORT_FIELD_LABELS,
  type SortMode,
} from "@/lib/epic-sort";
import { EPIC_NODE_LABELS } from "@/lib/artifacts/node-display";
import { useState } from "react";
import type { MenuItem } from "../../../shell/bar";
import { KIND_SYMBOLS } from "../kinds";
import type { Kind } from "../useArtifact";

/** How the person arranged a task's artifacts. */
export interface ArtifactListView {
  readonly sort: SortMode;
  /** Only these kinds, or all of them when empty. */
  readonly kinds: readonly Kind[];
}

const DEFAULT_VIEW: ArtifactListView = { sort: DEFAULT_SORT_MODE, kinds: [] };
const KINDS: readonly Kind[] = [
  "spec",
  "ticket",
  "story",
  "review",
  "html",
  "canvas",
  "file",
];

export function isChanged({ sort, kinds }: ArtifactListView): boolean {
  return kinds.length > 0 || !isDefaultSort(sort);
}

/** Each task's view, until the app closes. */
const views = new Map<string, ArtifactListView>();

export function useArtifactListView(taskId: string) {
  const [view, setView] = useState(() => views.get(taskId) ?? DEFAULT_VIEW);
  return [
    view,
    (next: ArtifactListView): void => {
      if (isChanged(next)) views.set(taskId, next);
      else views.delete(taskId);
      setView(next);
    },
  ] as const;
}

export function viewMenu(
  view: ArtifactListView,
  /** Matches keep the order the computer ranked them in. */
  searching: boolean,
  change: (next: ArtifactListView) => void,
): readonly MenuItem[] {
  const { sort, kinds } = view;
  const descending = sort.direction === SORT_DIRECTION.Desc;
  const order: readonly MenuItem[] = searching
    ? [{ title: "Relevance", selected: true, disabled: true }]
    : [
        ...ARTIFACT_SORT_FIELDS.map((field) => ({
          title: SORT_FIELD_LABELS[field],
          selected: sort.field === field,
          onPress: () => change({ ...view, sort: { ...sort, field } }),
        })),
        {
          title: descending ? "Descending" : "Ascending",
          symbol: descending ? "arrow.down" : "arrow.up",
          onPress: () =>
            change({
              ...view,
              sort: {
                ...sort,
                direction: descending
                  ? SORT_DIRECTION.Asc
                  : SORT_DIRECTION.Desc,
              },
            }),
        },
      ];
  return [
    { title: "", inline: true, children: order },
    {
      title: "Type",
      symbol: "line.3.horizontal.decrease",
      children: KINDS.map((kind) => {
        const selected = kinds.includes(kind);
        return {
          title: EPIC_NODE_LABELS[kind],
          symbol: KIND_SYMBOLS[kind],
          selected,
          onPress: () =>
            change({
              ...view,
              kinds: selected
                ? kinds.filter((other) => other !== kind)
                : [...kinds, kind],
            }),
        };
      }),
    },
    ...(isChanged(view)
      ? [
          {
            title: "Reset view",
            symbol: "arrow.counterclockwise" as const,
            onPress: () => change(DEFAULT_VIEW),
          },
        ]
      : []),
  ];
}
