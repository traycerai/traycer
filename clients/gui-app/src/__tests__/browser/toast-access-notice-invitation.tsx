import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { ActionToastContent } from "@/components/layout/bridges/action-toast-content";
import { Toaster } from "@/components/ui/sonner";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import { epicAccessToast } from "@/lib/toast/channels";
import { setMobileApp } from "@/lib/mobile-app";
import {
  MOVE_INVITATION_TOAST_ID,
  markMoveInvitationShown,
} from "@/lib/toast/onboarding-reminder-toast";
import "@/index.css";

function publishAccessNotice(): void {
  epicAccessToast("example").info(
    'You no longer have access to "Example task"',
  );
}

function publishMoveInvitation(): void {
  markMoveInvitationShown();
  toast(
    <ActionToastContent
      toastId={MOVE_INVITATION_TOAST_ID}
      eyebrow={null}
      title={GETTING_STARTED.definitions.move.label}
      description={GETTING_STARTED.definitions.move.description ?? ""}
      actionLabel="Move to Personal"
      onAction={() => {
        document.title = "Move selected";
      }}
      onLater={() => undefined}
    />,
    {
      id: MOVE_INVITATION_TOAST_ID,
      description: null,
      duration: Infinity,
      cancel: null,
    },
  );
}

export function ToastAccessNoticeInvitationFixture(): React.ReactElement {
  useEffect(() => {
    const order = new URLSearchParams(window.location.search).get("order");
    if (order === "invitation-first") {
      publishMoveInvitation();
      publishAccessNotice();
      return;
    }
    publishAccessNotice();
    publishMoveInvitation();
  }, []);

  return <Toaster />;
}

setMobileApp(
  new URLSearchParams(window.location.search).get("mobile-app") === "1",
);
const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(<ToastAccessNoticeInvitationFixture />);
