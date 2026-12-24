import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ListFilter } from "lucide-react";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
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
import { watchOverlayGeometry } from "@/lib/dom/watch-overlay-geometry";
import {
  ALL_NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from "@/lib/notifications/notification-category";
import {
  ALL_NOTIFICATION_SEVERITIES,
  NOTIFICATION_SEVERITIES,
  NOTIFICATION_SEVERITY_LABELS,
} from "@/lib/notifications/notification-severity";

// A `Record` gives every category exactly one label, and TypeScript rejects
// the object if a category is ever added without one - unlike a hand-listed
// options array, which would silently omit it instead of failing to compile.
const CATEGORY_LABEL: Readonly<Record<NotificationCategory, string>> = {
  task: "Task activity",
  collaboration: "Collaboration",
  system: "System issues",
};

interface NotificationFilterMenuProps {
  readonly unreadOnly: boolean;
  readonly severities: ReadonlySet<HostNotificationSeverity>;
  readonly categories: ReadonlySet<NotificationCategory>;
  readonly onUnreadOnlyChange: (next: boolean) => void;
  readonly onToggleSeverity: (severity: HostNotificationSeverity) => void;
  readonly onToggleCategory: (category: NotificationCategory) => void;
  /** Fires on every Radix-driven open/close transition, including the menu's
   * own outside-pointerdown self-dismissal - never on a call the ancestor
   * Popover's guard makes itself. Lets that guard read live open state via a
   * ref instead of re-deriving it, without controlling `open` here (see
   * below). */
  readonly onOpenChange: (open: boolean) => void;
  /** Reports the physical pointer location before the modal menu releases
   * its body lock, while the ancestor popover is still pointer-disabled. */
  readonly onPointerDownOutside: (point: {
    readonly clientX: number;
    readonly clientY: number;
  }) => void;
}

/**
 * Whole-feed filter menu: an independent Unread-only toggle, multi-select
 * notification kinds matching Settings → Alerts (Needs action, Failure, Done,
 * Info), and multi-select source categories (Task activity, Collaboration,
 * System issues). Applies across Needs attention and Recent activity. Checkbox
 * items suppress their default select-to-close behavior so multiple filters
 * can be toggled in one open. Stays modal (default) and uncontrolled: an
 * earlier attempt to control `open` from the ancestor Popover left Radix's
 * exit animation permanently stuck at `data-state="closed"` + `opacity:1`
 * (even for Escape) - a real Presence bug under controlled mode in this Radix
 * version, verified live. `onOpenChange` is observation-only (no `open` prop
 * passed back in), so Radix still owns `open` internally and that Presence
 * bug does not reappear. The ancestor Popover's onFocusOutside guard (in
 * notifications-bell.tsx) is what stops this menu's modality from
 * dismissing the whole flyout when this menu opens; its onPointerDownOutside
 * guard reads this callback's ref to decide whether a synthetic Escape is
 * still needed to close this menu through Radix's own uncontrolled Escape
 * path, or whether the menu already dismissed itself first.
 */
export function NotificationFilterMenu(
  props: NotificationFilterMenuProps,
): ReactNode {
  const mobile = useIsMobileViewport();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const reservedSpace = useRef(0);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<{
    side: "left" | "right" | "bottom";
    offset: number;
    maxHeight: number | null;
  }>({ side: "bottom", offset: 4, maxHeight: null });
  const measure = useCallback(() => {
    const trigger = triggerRef.current;
    const feed = trigger?.closest<HTMLElement>("[data-notification-center]");
    if (trigger === null || feed === null || feed === undefined) return;
    const button = trigger.getBoundingClientRect();
    const box = feed.getBoundingClientRect();
    const width =
      13 *
      (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) ||
        16);
    const left = box.left - 12;
    const right = window.innerWidth - box.right - 12;
    let next: {
      side: "left" | "right" | "bottom";
      offset: number;
      maxHeight: number | null;
    };
    if (right >= width)
      next = {
        side: "right",
        offset: Math.max(4, box.right - button.right + 4),
        maxHeight: null,
      };
    else if (left >= width)
      next = {
        side: "left",
        offset: Math.max(4, button.left - box.left + 4),
        maxHeight: null,
      };
    else {
      const footerHeight =
        feed.querySelector("footer")?.getBoundingClientRect().height ?? 0;
      const rem =
        Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        ) || 16;
      next = {
        side: "bottom",
        offset: 4,

        maxHeight: Math.max(
          2 * rem,
          Math.floor(box.bottom - button.bottom - footerHeight - 6 * rem - 8),
        ),
      };
    }
    const scrollport = feed.querySelector<HTMLElement>(
      '[data-testid="notifications-feed-scrollport"]',
    );
    const content = contentRef.current;
    if (scrollport !== null) {
      const baseline =
        scrollport.getBoundingClientRect().top - reservedSpace.current;
      const contentBox = content?.getBoundingClientRect();
      const space =
        next.side === "bottom" && contentBox !== undefined
          ? Math.max(0, Math.ceil(contentBox.bottom - baseline + 4))
          : 0;
      if (space !== reservedSpace.current) {
        reservedSpace.current = space;
        feed.style.setProperty("--notification-filter-space", `${space}px`);
      }
    }
    setPlacement((previous) =>
      previous.side === next.side &&
      previous.offset === next.offset &&
      previous.maxHeight === next.maxHeight
        ? previous
        : next,
    );
  }, []);
  useEffect(() => {
    if (!open || mobile) return;
    const feed = triggerRef.current?.closest<HTMLElement>(
      "[data-notification-center]",
    );
    const stop = watchOverlayGeometry(
      triggerRef,
      contentRef,
      "[data-notification-center]",
      measure,
    );
    return () => {
      stop();
      feed?.style.removeProperty("--notification-filter-space");
      reservedSpace.current = 0;
    };
  }, [open, mobile, measure]);
  const isDefault =
    !props.unreadOnly &&
    props.severities.size === ALL_NOTIFICATION_SEVERITIES.size &&
    props.categories.size === ALL_NOTIFICATION_CATEGORIES.size;

  return (
    <DropdownMenu
      onOpenChange={(next) => {
        if (next && !mobile) measure();
        setOpen(next);
        props.onOpenChange(next);
      }}
    >
      <TooltipWrapper
        label={isDefault ? "Filter notifications" : "Filters active"}
        side="bottom"
        sideOffset={6}
        align="end"
      >
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="muted"
            size="icon-sm"
            data-testid="notifications-filter-trigger"
            aria-label="Filter notifications"
            aria-description={isDefault ? undefined : "Filters active"}
            className="relative"
          >
            <ListFilter className="size-3.5" aria-hidden />
            {!isDefault && (
              <span
                aria-hidden
                data-active-filter-indicator=""
                data-testid="notifications-filter-active-dot"
                className="absolute -right-0.5 -top-0.5 size-2 rounded-full border border-foreground bg-primary ring-2 ring-background"
              />
            )}
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        ref={contentRef}
        side={mobile ? "bottom" : placement.side}
        sideOffset={mobile ? 4 : placement.offset}
        align={mobile || placement.side === "bottom" ? "end" : "start"}
        data-testid="notifications-filter-menu"
        collisionPadding={
          mobile ? undefined : { top: 56, right: 8, bottom: 8, left: 8 }
        }
        className="w-52"
        style={
          mobile || placement.maxHeight === null
            ? undefined
            : {
                maxHeight: `min(${placement.maxHeight}px, var(--radix-dropdown-menu-content-available-height))`,
              }
        }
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
            {CATEGORY_LABEL[category]}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
