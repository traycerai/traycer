import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useLocalStoreRebindMutation } from "@/hooks/local-store/use-local-store-rebind-mutation";
import {
  closeLocalStoreRepair,
  useLocalStoreRepairStore,
  type LocalStoreRepairRequest,
} from "@/stores/local-store/local-store-repair-store";

/**
 * The repair route for a create the host refused because its local store would
 * not open.
 *
 * Mount app-wide so someone creating their first local task can reach
 * repair without an existing task to open. The create refusal arrives as
 * data in a mutation callback with no component context, so pass it
 * through the store.
 */
export function LocalStoreRepairDialogHost(): React.ReactNode {
  const pending = useLocalStoreRepairStore((state) => state.pending);
  if (pending === null) return null;
  // Keyed by host so a second refusal on a DIFFERENT machine remounts rather
  // than reusing the first host's negotiated gate and mutation.
  return <LocalStoreRepairDialog key={pending.hostId} request={pending} />;
}

function LocalStoreRepairDialog(props: {
  readonly request: LocalStoreRepairRequest;
}): React.ReactNode {
  const { hostId, refusal } = props.request;
  const rebindLocalStore = useLocalStoreRebindMutation(hostId);
  // Check the refusing host's manifest. Older hosts can refuse creation
  // without supporting repair. Treat an unknown manifest as unsupported.
  const rebindSupported = useHostSupportsMethod(
    hostId,
    "host.rebindLocalStore",
  );
  // reportEpicCreateRefusal sends only local-store-unavailable here.
  // Missing attachment bytes need a client upload. Admit any new repairable
  // kinds upstream where the full refusal is available. Show the host's
  // message and remedy even when rebind is unavailable.
  const repairable = rebindSupported;
  const [repairRefusal, setRepairRefusal] = useState<{
    readonly message: string;
    readonly remedy: string;
  } | null>(null);
  // The latest request wins. Same-host refusals reuse this dialog, so
  // reset during render. An effect would paint the old remedy for a frame.
  const [refusalFor, setRefusalFor] = useState(props.request);
  if (refusalFor !== props.request) {
    setRefusalFor(props.request);
    setRepairRefusal(null);
  }
  const shownRemedy = repairRefusal?.remedy ?? refusal.remedy;
  const shownMessage = repairRefusal?.message ?? refusal.message;
  // Put the warning in the description's single paragraph. The dialog
  // treats cascadeSummary as a count of nested items to delete.
  const paragraph = repairable
    ? `${shownMessage} ${shownRemedy} ${REBIND_CLAIMS_WARNING}`
    : `${shownMessage} ${shownRemedy}`;
  return (
    <ConfirmDestructiveDialog
      // The pending request owns visibility. Closing clears that request.
      open
      onOpenChange={(open) => {
        if (!open) closeLocalStoreRepair();
      }}
      title="Couldn't create the task"
      description={paragraph}
      cascadeSummary={null}
      blockedReason={
        repairable
          ? null
          : "This host can't repair its own store from here. Follow the steps above on the computer itself."
      }
      actionLabel="Rebind local store"
      isPending={
        rebindLocalStore.isPending || rebindLocalStore.isHostEntryPending
      }
      onConfirm={() => {
        rebindLocalStore.mutate(
          { confirmOldHostStopped: true },
          {
            onSuccess: (response) => {
              // A healthy store needs no rebind. Close the stale refusal
              // on either success and let the user retry creation manually.
              if (
                response.status === "rebound" ||
                response.status === "not-needed"
              ) {
                closeLocalStoreRepair();
                toast.success(
                  "Local store repaired. Try creating the task again.",
                );
                return;
              }
              // The newer rebind refusal gives the more specific remedy.
              setRepairRefusal({
                message: response.message,
                remedy: response.remedy,
              });
            },
          },
        );
      }}
    />
  );
}

const REBIND_CLAIMS_WARNING =
  "Rebinding claims this data directory for this host. Confirm that no other Traycer host is using it — rebinding while another host is writing could put your local data at risk.";
