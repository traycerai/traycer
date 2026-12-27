import { Fragment, useRef, type ReactNode, type RefObject } from "react";
import { Ellipsis } from "lucide-react";
import { ConfirmMenuItem } from "@/components/factory-dashboard/changes/confirm-menu-item";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** What the open tab lets a person do to it. */
export interface DashboardTabMenuActions {
  readonly tabId: string;
  readonly onRename: () => void;
  /** `null` at that end of the row. */
  readonly onMoveLeft: (() => void) | null;
  readonly onMoveRight: (() => void) | null;
  /** `null` for the last tab, which stays. */
  readonly onRemove: (() => void) | null;
  readonly onResetAll: () => void;
}

interface DashboardMenuProps {
  readonly trigger: RefObject<HTMLButtonElement | null>;
  /** On a phone these lead the menu; elsewhere the row has them. */
  readonly onChange: (() => void) | null;
  readonly onNewTab: (() => void) | null;
  /** `null` on a tab with no chart a label narrows. */
  readonly onFilter: (() => void) | null;
  /** `null` for a viewer, and on a computer that cannot save it. */
  readonly tab: DashboardTabMenuActions | null;
  /** `null` for a tab without a default to go back to. */
  readonly onReset: (() => void) | null;
  /** `null` on a computer that cannot copy it. */
  readonly onCopyLayout: (() => void) | null;
  readonly onCopyImage: (() => void) | null;
  readonly onShareImage: (() => void) | null;
  readonly onDownloadImage: (() => void) | null;
  /** `null` in the tile, and where the row has it. */
  readonly onOpenAsTile: (() => void) | null;
  readonly onAccountUsage: () => void;
  /** Finds the field a choice opened, else the open tab, to take the focus. */
  readonly fieldFor: () => HTMLElement | null;
}

interface MenuGroup {
  readonly name: string;
  readonly entries: readonly ReactNode[];
}

/** Everything about the dashboard that is not on a chart. */
export function DashboardMenu(props: DashboardMenuProps): ReactNode {
  const movesFocus = useRef(false);
  const {
    trigger,
    fieldFor,
    tab,
    onAccountUsage,
    onChange,
    onCopyImage,
    onCopyLayout,
    onDownloadImage,
    onFilter,
    onNewTab,
    onOpenAsTile,
    onReset,
    onShareImage,
  } = props;
  const groups: readonly MenuGroup[] = [
    {
      name: "open tab",
      entries: [
        onChange === null ? null : (
          <FieldItem
            key="Change dashboard"
            label="Change dashboard"
            movesFocusRef={movesFocus}
            onSelect={onChange}
          />
        ),
        onNewTab === null ? null : (
          <FieldItem
            key="New tab"
            label="New tab"
            movesFocusRef={movesFocus}
            onSelect={onNewTab}
          />
        ),
        onFilter === null ? null : (
          <FieldItem
            key="Filter by label"
            label="Filter by label"
            movesFocusRef={movesFocus}
            onSelect={onFilter}
          />
        ),
      ],
    },
    {
      name: "arrange",
      entries:
        tab === null
          ? []
          : [
              <FieldItem
                key="Rename tab"
                label="Rename tab"
                movesFocusRef={movesFocus}
                onSelect={tab.onRename}
              />,
              <MoveTab key="move" tab={tab} />,
              // By its tab: a second press never removes another one, which
              // took the place of the tab the first press was on.
              <RemoveTab
                key={`remove ${tab.tabId}`}
                tab={tab}
                movesFocusRef={movesFocus}
              />,
            ],
    },
    {
      name: "reset",
      entries: [
        item("Reset this tab to default", onReset),
        item("Reset all tabs to default", tab === null ? null : tab.onResetAll),
      ],
    },
    {
      name: "layout",
      entries: [item("Copy layout to other tasks", onCopyLayout)],
    },
    {
      name: "image",
      entries: [
        item("Copy image", onCopyImage),
        item("Share image", onShareImage),
        item("Download image", onDownloadImage),
      ],
    },
    {
      name: "elsewhere",
      entries: [
        item("Open in panel", onOpenAsTile),
        item("Account usage", onAccountUsage),
      ],
    },
  ];
  const drawn = groups.filter((group) =>
    group.entries.some((entry) => entry !== null),
  );
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) movesFocus.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Dashboard menu"
          data-testid="dashboard-menu"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-auto min-w-56"
        onCloseAutoFocus={(event) => {
          // The closing menu takes the focus back to its button, from a field a
          // choice opened and after a removed tab alike.
          if (!movesFocus.current) return;
          const field = fieldFor();
          if (field === null) return;
          event.preventDefault();
          field.focus();
        }}
      >
        {drawn.map((group, at) => (
          <Fragment key={group.name}>
            {at === 0 ? null : <DropdownMenuSeparator />}
            {group.entries}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function item(label: string, onSelect: (() => void) | null): ReactNode {
  return onSelect === null ? null : (
    <DropdownMenuItem key={label} onSelect={onSelect}>
      {label}
    </DropdownMenuItem>
  );
}

/** An entry that opens a field, which takes the focus once the menu closes. */
function FieldItem(props: {
  readonly label: string;
  readonly movesFocusRef: RefObject<boolean>;
  readonly onSelect: () => void;
}): ReactNode {
  const { label, movesFocusRef, onSelect } = props;
  return (
    <DropdownMenuItem
      onSelect={() => {
        movesFocusRef.current = true;
        onSelect();
      }}
    >
      {label}
    </DropdownMenuItem>
  );
}

function MoveTab(props: { readonly tab: DashboardTabMenuActions }): ReactNode {
  const { onMoveLeft, onMoveRight } = props.tab;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        disabled={onMoveLeft === null && onMoveRight === null}
      >
        Move tab
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuItem
          disabled={onMoveLeft === null}
          onSelect={() => onMoveLeft?.()}
        >
          Left
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={onMoveRight === null}
          onSelect={() => onMoveRight?.()}
        >
          Right
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function RemoveTab(props: {
  readonly tab: DashboardTabMenuActions;
  readonly movesFocusRef: RefObject<boolean>;
}): ReactNode {
  const { movesFocusRef, tab } = props;
  const { onRemove } = tab;
  return (
    <ConfirmMenuItem
      label="Remove tab"
      confirmLabel="Click again to remove"
      testId="dashboard-remove-tab"
      onConfirm={
        onRemove === null
          ? null
          : () => {
              movesFocusRef.current = true;
              onRemove();
            }
      }
    />
  );
}
