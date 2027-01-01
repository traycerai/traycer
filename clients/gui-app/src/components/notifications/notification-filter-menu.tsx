import type { ReactNode } from "react";
import { ListFilter } from "lucide-react";
import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  ALL_NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_LABELS,
  type NotificationCategory,
} from "@/lib/notifications/notification-category";
import {
  ALL_NOTIFICATION_SEVERITIES,
  NOTIFICATION_SEVERITIES,
  NOTIFICATION_SEVERITY_LABELS,
} from "@/lib/notifications/notification-severity";

interface NotificationFilterMenuProps {
  readonly unreadOnly: boolean;
  readonly severities: ReadonlySet<HostNotificationSeverity>;
  readonly categories: ReadonlySet<NotificationCategory>;
  readonly onUnreadOnlyChange: (next: boolean) => void;
  readonly onToggleSeverity: (severity: HostNotificationSeverity) => void;
  readonly onToggleCategory: (category: NotificationCategory) => void;
  /** Observe Radix transitions, including outside-pointer dismissal, so
   * the parent guard can check its ref before sending Escape. */
  readonly onOpenChange: (open: boolean) => void;
  /** Reports the physical pointer location before the modal menu releases
   * its body lock, while the ancestor popover is still pointer-disabled. */
  readonly onPointerDownOutside: (point: {
    readonly clientX: number;
    readonly clientY: number;
  }) => void;
}

/**
 * Filters apply across the feed. Prevent checkbox selection from closing
 * the menu so several filters can change in one visit.
 * Keep the menu modal and uncontrolled. Controlling `open` can leave
 * the menu visible with data-state="closed" even after Escape. The
 * parent guards outside focus to keep the popover open and observes
 * dismissal to avoid sending Escape after Radix already closed the menu.
 */
export function NotificationFilterMenu(
  props: NotificationFilterMenuProps,
): ReactNode {
  const isDefault =
    !props.unreadOnly &&
    props.severities.size === ALL_NOTIFICATION_SEVERITIES.size &&
    props.categories.size === ALL_NOTIFICATION_CATEGORIES.size;

  return (
    <DropdownMenu onOpenChange={props.onOpenChange}>
      <TooltipWrapper label="Filter" side="bottom" sideOffset={6} align="end">
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            data-testid="notifications-filter-trigger"
            aria-label="Filter notifications"
            className="relative"
          >
            <ListFilter className="size-3.5" aria-hidden />
            {!isDefault && (
              <span
                aria-hidden
                data-testid="notifications-filter-active-dot"
                className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-primary"
              />
            )}
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        align="end"
        data-testid="notifications-filter-menu"
        className="w-52"
        onPointerDownOutside={(event) => {
          const { clientX, clientY } = event.detail.originalEvent;
          props.onPointerDownOutside({ clientX, clientY });
        }}
      >
        <DropdownMenuCheckboxItem
          checked={props.unreadOnly}
          onCheckedChange={props.onUnreadOnlyChange}
          onSelect={(event) => event.preventDefault()}
          data-testid="notifications-filter-unread-only"
        >
          Unread only
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Kind</DropdownMenuLabel>
        {NOTIFICATION_SEVERITIES.map((severity) => (
          <DropdownMenuCheckboxItem
            key={severity}
            checked={props.severities.has(severity)}
            onCheckedChange={() => props.onToggleSeverity(severity)}
            onSelect={(event) => event.preventDefault()}
            data-testid={`notifications-filter-kind-${severity}`}
          >
            {NOTIFICATION_SEVERITY_LABELS[severity]}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Categories</DropdownMenuLabel>
        {[...ALL_NOTIFICATION_CATEGORIES].map((category) => (
          <DropdownMenuCheckboxItem
            key={category}
            checked={props.categories.has(category)}
            onCheckedChange={() => props.onToggleCategory(category)}
            onSelect={(event) => event.preventDefault()}
            data-testid={`notifications-filter-category-${category}`}
          >
            {NOTIFICATION_CATEGORY_LABELS[category]}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
