import { useEffect } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { ActionToastContent } from "@/components/layout/bridges/action-toast-content";
import { OfferToastContent } from "@/components/layout/bridges/offer-toast-content";
import { Toaster } from "@/components/ui/sonner";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import { epicAccessToast } from "@/lib/toast/channels";
import { useOffersBehindSettings } from "@/lib/toast/offers-behind-settings";
import { setMobileApp } from "@/lib/mobile-app";
import {
  MOVE_INVITATION_TOAST_ID,
  markMoveInvitationShown,
  markMoveInvitationAnswered,
} from "@/lib/toast/onboarding-reminder-toast";
import {
  openMoveDialog,
  useOnePlanMoveStore,
} from "@/stores/settings/one-plan-move-store";
import "@/index.css";

function publishAccessNotice(): void {
  epicAccessToast("example").info(
    'You no longer have access to "Example task"',
  );
}

function publishMoveInvitation(): void {
  markMoveInvitationShown();
  toast(
    <OfferToastContent
      toastId={MOVE_INVITATION_TOAST_ID}
      eyebrow={null}
      title={GETTING_STARTED.definitions.move.label}
      description={GETTING_STARTED.definitions.move.description ?? ""}
      actionLabel="Move to Personal"
      onAction={() => {
        markMoveInvitationAnswered();
        openMoveDialog({
          hostId: "this-computer",
          from: "local",
          to: { kind: "personal" },
        });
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

function publishUpdateThenImport(): void {
  const shared = {
    eyebrow: null,
    description: "Example",
    onAction: () => undefined,
    onLater: null,
  };
  const options = { description: null, duration: Infinity, cancel: null };
  toast(
    <ActionToastContent
      {...shared}
      toastId="update"
      title="Update ready"
      actionLabel="Restart"
    />,
    { ...options, id: "update" },
  );
  toast(
    <OfferToastContent
      {...shared}
      toastId="import"
      title="Import sessions"
      actionLabel="Import work…"
    />,
    { ...options, id: "import" },
  );
}

export function ToastAccessNoticeInvitationFixture(): React.ReactElement {
  useEffect(() => {
    const order = new URLSearchParams(window.location.search).get("order");
    if (order === "update-then-import") {
      publishUpdateThenImport();
      return;
    }
    if (order === "invitation-first") {
      publishMoveInvitation();
      publishAccessNotice();
      return;
    }
    publishAccessNotice();
    publishMoveInvitation();
  }, []);

  const moving = useOnePlanMoveStore((state) => state.request !== null);
  return (
    <>
      <button type="button" onClick={publishMoveInvitation}>
        Finish sign-in
      </button>
      {moving ? (
        <button
          type="button"
          onClick={() => useOnePlanMoveStore.getState().close()}
        >
          Close move
        </button>
      ) : null}
      <button
        type="button"
        onClick={() =>
          useOffersBehindSettings.setState((state) => ({
            behind: !state.behind,
          }))
        }
      >
        Settings
      </button>
      <button
        type="button"
        style={{ position: "fixed", right: 60, bottom: 50 }}
        onClick={() => {
          document.title = "Control pressed";
        }}
      >
        Covered control
      </button>
      <Toaster />
    </>
  );
}

setMobileApp(
  new URLSearchParams(window.location.search).get("mobile-app") === "1",
);
const container = document.querySelector("#root");
if (container === null) throw new Error("fixture root missing");
createRoot(container).render(<ToastAccessNoticeInvitationFixture />);
