import type { ReactNode } from "react";
import { PanelLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMobileSidebarButton } from "@/components/layout/tabs/mobile-strip-form-context";
import { useDockedSidebarStore } from "@/stores/layout/docked-sidebar-store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { useCountedNotificationSeverities } from "@/stores/notifications/counted-notification-severities-store";
import {
  needsYouItemEpicId,
  useNeedsYouItems,
} from "@/stores/notifications/needs-you-items";
import { useNeedsYouItemsStillWaiting } from "@/stores/task-bots/needs-you-prompts";

/**
 * Shows the open Duo's hidden sidebar: docked beside the content, or over it
 * while two tiles leave no room. The dot stands in for the rows it hides: a
 * task other than the one on screen waits on the person.
 */
export function MobileSidebarButton(props: {
  /** The task on screen, whose own waiting prompts are already in view. */
  readonly epicId: string | null;
}): ReactNode {
  const { epicId } = props;
  const opens = useMobileSidebarButton();
  const setDocked = useDockedSidebarStore((state) => state.setDocked);
  const setOver = useMobileNavStore((state) => state.setOpen);
  const counted = useCountedNotificationSeverities().needs_action;
  const items = useNeedsYouItemsStillWaiting(useNeedsYouItems("all"), true);
  const waiting =
    counted &&
    items.some((item) => {
      const waitingEpicId = needsYouItemEpicId(item);
      return waitingEpicId !== null && waitingEpicId !== epicId;
    });
  return (
    <Button
      type="button"
      variant="muted"
      size="icon-touch"
      aria-label={
        waiting ? "Show sidebar, another task needs you" : "Show sidebar"
      }
      data-testid="mobile-sidebar-button"
      onClick={() => {
        if (opens === "over") setOver(true);
        else setDocked(true);
      }}
      className="relative shrink-0"
    >
      <PanelLeft className="size-4" />
      {waiting ? (
        <span
          aria-hidden
          data-testid="mobile-sidebar-button-dot"
          className="absolute top-1.5 right-1.5 size-2 rounded-full bg-warning ring-2 ring-background"
        />
      ) : null}
    </Button>
  );
}
