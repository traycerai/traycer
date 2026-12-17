import { ArrowDownWideNarrow, ArrowUpNarrowWide } from "lucide-react";
import {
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
  type ChatArchiveVisibility,
  type ChatOwnershipFilter,
} from "@/stores/epics/left-panel-store";
import {
  CHAT_ARCHIVE_VISIBILITY_OPTIONS,
  CHAT_OWNERSHIP_OPTIONS,
} from "./epic-sidebar-view-menu-shared";

/**
 * Field and direction pickers for a panel's sort mode, plus a reset that only
 * appears once the mode is off its default.
 *
 * Every item preventDefaults its own select so the menu stays open: ordering is
 * a control the user re-aims (pick a field, then flip the direction), and a
 * menu that closed on the first pick would have to be reopened to finish the
 * thought.
 */
export function OrderingDetail(props: {
  readonly fields: ReadonlyArray<SortField>;
  readonly sort: SortMode;
  readonly onFieldChange: (field: SortField) => void;
  readonly onToggleDirection: () => void;
}) {
  return (
    <>
      <DropdownMenuLabel>Order by</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={props.sort.field}
        onValueChange={(next) => {
          const match = props.fields.find((field) => field === next);
          if (match !== undefined) props.onFieldChange(match);
        }}
      >
        {props.fields.map((field) => (
          <DropdownMenuRadioItem
            key={field}
            value={field}
            onSelect={(event) => event.preventDefault()}
          >
            {SORT_FIELD_LABELS[field]}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuRadioGroup value={props.sort.direction}>
        <DropdownMenuRadioItem
          value={SORT_DIRECTION.Desc}
          onSelect={(event) => {
            event.preventDefault();
            if (props.sort.direction !== SORT_DIRECTION.Desc) {
              props.onToggleDirection();
            }
          }}
        >
          <ArrowDownWideNarrow className="size-4" />
          Descending
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem
          value={SORT_DIRECTION.Asc}
          onSelect={(event) => {
            event.preventDefault();
            if (props.sort.direction !== SORT_DIRECTION.Asc) {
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
