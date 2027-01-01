import {
  BOTS_ORDERING_FIELDS,
  botsOrderingWithField,
  type BotsOrdering,
} from "@/lib/bots-in-tasks/bots-ordering";
import type { CSSProperties } from "react";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import {
  EPIC_NODE_ICONS,
  EPIC_NODE_LABELS,
} from "@/lib/artifacts/node-display";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { ArrowDownWideNarrow, ArrowUpNarrowWide } from "lucide-react";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  SORT_DIRECTION,
  SORT_FIELD_LABELS,
  type SortField,
  type SortMode,
} from "@/lib/epic-sort";
import {
  flipDirection,
  useArtifactTypeFilter,
  useLeftPanelStore,
  type ChatArchiveVisibility,
  type ChatOwnershipFilter,
} from "@/stores/epics/left-panel-store";
import {
  CHAT_ARCHIVE_VISIBILITY_OPTIONS,
  CHAT_OWNERSHIP_OPTIONS,
  CUSTOM_ORDERING_LABEL,
} from "./epic-sidebar-view-menu-shared";

/** The Bots list's ordering: Custom, or a sort and its direction. */
export function BotsOrderingDetail(props: {
  readonly choose: (ordering: BotsOrdering) => void;
  readonly ordering: BotsOrdering;
  readonly rowClassName: string;
}) {
  const { choose, ordering } = props;
  return (
    <OrderingDetail
      fields={BOTS_ORDERING_FIELDS}
      sort={ordering}
      rowClassName={props.rowClassName}
      onCustom={() => choose(null)}
      onFieldChange={(field) => choose(botsOrderingWithField(ordering, field))}
      onToggleDirection={() => {
        if (ordering === null) return;
        choose({
          ...ordering,
          direction: flipDirection(ordering.direction),
        });
      }}
    />
  );
}

const CUSTOM_ORDERING = "custom";

/**
 * A list with an order of its own passes `onCustom`: Custom then leads the
 * fields, and a `null` sort is that order, which has no direction.
 *
 * Every item preventDefaults its own select so the menu stays open: ordering is
 * a control the user re-aims (pick a field, then flip the direction), and a
 * menu that closed on the first pick would have to be reopened to finish the
 * thought.
 */
export function OrderingDetail(props: {
  readonly fields: ReadonlyArray<SortField>;
  readonly sort: SortMode | null;
  readonly onCustom: (() => void) | null;
  readonly rowClassName: string | undefined;
  readonly onFieldChange: (field: SortField) => void;
  readonly onToggleDirection: () => void;
}) {
  return (
    <>
      <DropdownMenuLabel>Order by</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={props.sort?.field ?? CUSTOM_ORDERING}
        onValueChange={(next) => {
          if (next === CUSTOM_ORDERING) {
            props.onCustom?.();
            return;
          }
          const match = props.fields.find((field) => field === next);
          if (match !== undefined) props.onFieldChange(match);
        }}
      >
        {props.onCustom === null ? null : (
          <DropdownMenuRadioItem
            value={CUSTOM_ORDERING}
            className={props.rowClassName}
            onSelect={(event) => event.preventDefault()}
          >
            {CUSTOM_ORDERING_LABEL}
          </DropdownMenuRadioItem>
        )}
        {props.fields.map((field) => (
          <DropdownMenuRadioItem
            key={field}
            value={field}
            className={props.rowClassName}
            onSelect={(event) => event.preventDefault()}
          >
            {SORT_FIELD_LABELS[field]}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuRadioGroup value={props.sort?.direction ?? ""}>
        <DropdownMenuRadioItem
          value={SORT_DIRECTION.Desc}
          disabled={props.sort === null}
          className={props.rowClassName}
          onSelect={(event) => {
            event.preventDefault();
            if (props.sort?.direction !== SORT_DIRECTION.Desc) {
              props.onToggleDirection();
            }
          }}
        >
          <ArrowDownWideNarrow className="size-4" />
          Descending
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem
          value={SORT_DIRECTION.Asc}
          disabled={props.sort === null}
          className={props.rowClassName}
          onSelect={(event) => {
            event.preventDefault();
            if (props.sort?.direction !== SORT_DIRECTION.Asc) {
              props.onToggleDirection();
            }
          }}
        >
          <ArrowUpNarrowWide className="size-4" />
          Ascending
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </>
  );
}

/** Archive visibility: which of unarchived / archived / all chats to render. */
export function ChatShowDetail(props: {
  readonly archiveVisibility: ChatArchiveVisibility;
  readonly setArchiveVisibility: (visibility: ChatArchiveVisibility) => void;
}) {
  return (
    <DropdownMenuRadioGroup
      value={props.archiveVisibility}
      onValueChange={(next) => {
        const match = CHAT_ARCHIVE_VISIBILITY_OPTIONS.find(
          (option) => option.value === next,
        );
        if (match !== undefined) {
          props.setArchiveVisibility(match.value);
        }
      }}
      data-testid="epic-sidebar-archive-visibility"
    >
      {CHAT_ARCHIVE_VISIBILITY_OPTIONS.map((option) => (
        <DropdownMenuRadioItem
          key={option.value}
          value={option.value}
          onSelect={(event) => event.preventDefault()}
          data-testid={`epic-sidebar-archive-visibility-${option.value}`}
        >
          {option.label}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

/** Ownership facet: everyone's agents, the viewer's own, or other people's. */
export function ChatOwnershipDetail(props: {
  readonly filterOwnership: ChatOwnershipFilter;
  readonly setChatOwnership: (ownership: ChatOwnershipFilter) => void;
}) {
  return (
    <DropdownMenuRadioGroup
      value={props.filterOwnership}
      onValueChange={(next) => {
        const match = CHAT_OWNERSHIP_OPTIONS.find(
          (option) => option.value === next,
        );
        if (match !== undefined) props.setChatOwnership(match.value);
      }}
    >
      {CHAT_OWNERSHIP_OPTIONS.map((option) => (
        <DropdownMenuRadioItem
          key={option.value}
          value={option.value}
          onSelect={(event) => event.preventDefault()}
        >
          {option.label}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

export function ViewMenuBadge(props: { readonly filterCount: number }) {
  if (props.filterCount <= 0) return null;
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-foreground px-0.5 text-micro leading-none font-semibold text-background ring-1 ring-background"
    >
      {props.filterCount}
    </span>
  );
}

const ARTIFACT_KIND_OPTIONS: readonly EpicArtifactKind[] = [
  "spec",
  "ticket",
  "story",
  "review",
  "html",
  "canvas",
  "file",
];

export function ArtifactTypeDetail({ epicId }: { readonly epicId: string }) {
  const kinds = useArtifactTypeFilter(epicId);
  const toggle = useLeftPanelStore((state) => state.toggleArtifactKind);
  const artifactIconColors = useSettingsStore(
    (state) => state.artifactIconColors,
  );
  const artifactIconColorMode = useSettingsStore(
    (state) => state.artifactIconColorMode,
  );

  return ARTIFACT_KIND_OPTIONS.map((kind) => {
    const TypeIcon = EPIC_NODE_ICONS[kind];
    const iconStyle =
      artifactIconColorMode === "byType"
        ? ({ "--swatch": artifactIconColors[kind] } as CSSProperties)
        : undefined;
    return (
      <DropdownMenuCheckboxItem
        key={kind}
        checked={kinds.includes(kind)}
        onCheckedChange={() => toggle(epicId, kind)}
        onSelect={(event) => event.preventDefault()}
      >
        <TypeIcon
          className={cn(
            "size-3.5",
            artifactIconColorMode === "byType" && "text-[var(--swatch)]",
            artifactIconColorMode === "none" && "text-muted-foreground",
          )}
          style={iconStyle}
        />
        {EPIC_NODE_LABELS[kind]}
      </DropdownMenuCheckboxItem>
    );
  });
}
