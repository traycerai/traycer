import { useRef, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Pencil, Tag } from "lucide-react";
import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import { FactoryLabelItem } from "@/components/task-bots/factory-label";
import {
  ContextMenuCheckboxItem,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useOrganization,
  useOrganizationView,
} from "@/hooks/organization/organization-context";
import { useServedByCloud } from "@/lib/host/serving-decision";
import { organizationKeys } from "@/lib/query-keys/organization-query-keys";
import { OrganizationDot } from "./organization-metadata";

/**
 * A task's Labels, ticked in place: "Factory" first where the menu knows the
 * task's kind, then the person's own labels, then "Manage labels…", which
 * opens the labels window for everything else (others' labels, creating,
 * renaming). A tick keeps the menu open.
 */
export function TaskLabelsSubmenu(props: {
  readonly taskId: string;
  /** Whether the person may change the task. */
  readonly canEdit: boolean;
  /** Drawn in a dropdown menu rather than a context menu. */
  readonly dropdown: boolean;
  /** A tab's menu: its labels may be changed where the cloud lists them for the task. */
  readonly poolLabelFallback: boolean;
  /** Whether the menu knows the task's kind, so it offers "Factory". */
  readonly factoryLabel: boolean;
  /** Whether the read that says if the person may change the task failed. */
  readonly rightsUnknown: boolean;
  /** Whether organization changes can be sent now. */
  readonly canEditOrganization: boolean;
}): ReactNode {
  const Sub = props.dropdown ? DropdownMenuSub : ContextMenuSub;
  const SubTrigger = props.dropdown
    ? DropdownMenuSubTrigger
    : ContextMenuSubTrigger;
  const SubContent = props.dropdown
    ? DropdownMenuSubContent
    : ContextMenuSubContent;
  const Item = props.dropdown ? DropdownMenuItem : ContextMenuItem;
  const CheckboxItem = props.dropdown
    ? DropdownMenuCheckboxItem
    : ContextMenuCheckboxItem;
  const Separator = props.dropdown
    ? DropdownMenuSeparator
    : ContextMenuSeparator;
  const subContentRef = useRef<HTMLDivElement>(null);
  const organization = useOrganization();
  const servedByCloud = useServedByCloud();
  const catalog = useOrganizationView((view) => view?.catalog, Object.is);
  const applied = useOrganizationView(
    (view) => view?.taskLabels[props.taskId]?.labels,
    Object.is,
  );
  const toggleLabel = useMutation({
    mutationKey: organizationKeys.workflow("toggle-label"),
    mutationFn: async (input: {
      readonly label: LabelDefinition;
      readonly attached: boolean;
    }) => {
      if (organization === null) return;
      await organization.command({
        kind: "labels",
        taskId: props.taskId,
        operations: [
          input.attached
            ? {
                operation: "remove",
                ownerId: input.label.ownerId,
                labelId: input.label.labelId,
              }
            : { operation: "attach", labelId: input.label.labelId },
        ],
      });
    },
  });
  const userId = organization?.userId ?? null;
  const own = (catalog ?? []).filter(
    (label) => label.kind === "custom" && label.ownerId === userId,
  );
  // The labels window's rule: the task's own editors, or on a tab the cloud
  // listing the task's labels, which it does only for a task the person may
  // change.
  const labelsEditable =
    props.canEditOrganization &&
    applied !== undefined &&
    (props.canEdit || (props.poolLabelFallback && servedByCloud));
  const attached = (label: LabelDefinition): boolean =>
    (applied ?? []).some(
      (entry) =>
        entry.ownerId === label.ownerId && entry.labelId === label.labelId,
    );
  return (
    <Sub>
      <SubTrigger>
        <Tag />
        Labels
      </SubTrigger>
      {/* As wide as its rows, up to the screen. Where the room beside its
          menu is narrower (a phone, its menu opened mid-screen), it moves
          back over its menu by what does not fit, rather than squeezing its
          rows to a few letters a line. */}
      <SubContent
        ref={subContentRef}
        className="w-max wrap-anywhere data-[side=left]:translate-x-[max(0px,calc(100%_-_var(--radix-popper-available-width)))] data-[side=right]:translate-x-[min(0px,calc(var(--radix-popper-available-width)_-_100%))]"
        onFocusOutside={(event) => {
          // Moved over its menu, it can open under a resting mouse pointer,
          // which then leaves the Labels row and hands focus to the menu
          // itself: a pointer on the submenu is not leaving it. Focus moved to
          // one of the menu's rows (the keyboard) still closes it.
          if (
            event.target instanceof HTMLElement &&
            event.target.getAttribute("role") === "menu" &&
            subContentRef.current?.matches(":hover") === true
          ) {
            event.preventDefault();
          }
        }}
      >
        {props.factoryLabel ? (
          <>
            <FactoryLabelItem
              taskId={props.taskId}
              canEdit={props.canEdit}
              rightsUnknown={props.rightsUnknown}
            />
            <Separator />
          </>
        ) : null}
        {own.map((label) => (
          <CheckboxItem
            key={label.labelId}
            checked={attached(label)}
            disabled={!labelsEditable || toggleLabel.isPending}
            onSelect={(event) => {
              event.preventDefault();
            }}
            onCheckedChange={() => {
              if (!labelsEditable || toggleLabel.isPending) return;
              toggleLabel.mutate({ label, attached: attached(label) });
            }}
          >
            <OrganizationDot color={label.color} />
            <span className="max-w-48 truncate">{label.name}</span>
          </CheckboxItem>
        ))}
        {own.length > 0 ? <Separator /> : null}
        <Item
          disabled={!props.canEditOrganization}
          onSelect={() =>
            organization?.openDialog({
              kind: "labels",
              taskId: props.taskId,
              canEdit: props.canEdit,
              poolFallback: props.poolLabelFallback,
            })
          }
        >
          <Pencil />
          Manage labels…
        </Item>
      </SubContent>
    </Sub>
  );
}
