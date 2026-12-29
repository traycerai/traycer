import { DraftsDialog } from "@/components/composer/drafts/drafts-dialog";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { appLogger } from "@/lib/logger";
import { resolveDesktopSupportBridge } from "@/lib/windows/desktop-capabilities";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useActiveEpicId } from "@/stores/epics/canvas/canvas-selectors";
import {
  useDesktopDialogStore,
  type DraftsDialogEntryPoint,
} from "@/stores/dialogs/desktop-dialog-store";
import { useDesktopAppUpdates } from "@/hooks/runner/use-desktop-app-updates";
import { useEpicOpenInNewWindowFlow } from "@/components/layout/hooks/use-epic-open-in-new-window";
import { UnsyncedEpicMoveDialog } from "@/components/layout/dialogs/unsynced-epic-move-dialog";
import { InstallGuidanceDialog } from "@/components/layout/dialogs/install-guidance-dialog";
import { WindowPromptDialogs } from "@/components/ui/dialog";
import { useAppUpdateCard } from "@/stores/host/drawn-door-cover-store";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  confirmAppUpdateInstall,
  readMainAppUpdatePromptBridge,
} from "@/lib/app-update/request-app-update-install";
import { AboutDetailsDialog } from "./desktop/about-details-dialog";
import { LogsChooserDialog } from "./desktop/logs-chooser-dialog";
import { OpenEpicInNewWindowDialog } from "./desktop/open-epic-in-new-window-dialog";

export function DesktopDialogHost(): ReactNode {
  const runnerHost = useRunnerHost();
  const support = useMemo(
    () => resolveDesktopSupportBridge(runnerHost),
    [runnerHost],
  );
  const appUpdates = useDesktopAppUpdates();
  const appUpdateSnapshot = appUpdates.snapshot;
  const draftsEntryPoint = useDesktopDialogStore(
    (state) => state.draftsEntryPoint,
  );
  const activeDialog = useDesktopDialogStore((state) => state.activeDialog);
  const updateUnsyncedEpics = useDesktopDialogStore(
    (state) => state.updateUnsyncedEpics,
  );
  const close = useDesktopDialogStore((state) => state.close);
  const openEpicInNewWindowFlow = useEpicOpenInNewWindowFlow();
  const mainUpdatePromptBridge = useMemo(
    () => readMainAppUpdatePromptBridge(),
    [],
  );
  const mainUpdateRequestId = useRef<string | null>(null);

  useEffect(() => {
    if (mainUpdatePromptBridge === null) return;
    const requests = mainUpdatePromptBridge.onAppUpdateInstallRequested(
      (request) => {
        mainUpdateRequestId.current = request.requestId;
        useDesktopDialogStore.getState().openUpdateUnsyncedConfirm(request);
        void mainUpdatePromptBridge
          .acknowledgeQuitRequest(request.requestId)
          .catch((error: unknown) => {
            appLogger.error(
              "[app-update] failed to acknowledge confirmation",
              {},
              error,
            );
          });
      },
    );
    const withdrawals = mainUpdatePromptBridge.onQuitRequestWithdrawn(
      ({ requestId }) => {
        if (mainUpdateRequestId.current !== requestId) return;
        mainUpdateRequestId.current = null;
        close();
      },
    );
    const cancelMainPrompt = (): void => {
      const requestId = mainUpdateRequestId.current;
      if (requestId === null) return;
      mainUpdateRequestId.current = null;
      void mainUpdatePromptBridge
        .respondToQuitRequest({
          requestId,
          decision: "userCancelled",
        })
        .catch((error: unknown) => {
          appLogger.error(
            "[app-update] failed to cancel confirmation",
            {},
            error,
          );
        });
    };
    const unsubscribe = useDesktopDialogStore.subscribe((state) => {
      if (state.activeDialog !== "update-unsynced-confirm") cancelMainPrompt();
    });
    return () => {
      requests.dispose();
      withdrawals.dispose();
      unsubscribe();
      cancelMainPrompt();
    };
  }, [close, mainUpdatePromptBridge]);

  // If guidance disappears while the dialog is open (defensive - there's no
  // normal flow that clears it mid-display), don't leave a stale dialog with no
  // content behind it.
  useEffect(() => {
    if (
      activeDialog === "install-guidance" &&
      appUpdateSnapshot.installGuidance === null
    ) {
      close();
    }
  }, [activeDialog, appUpdateSnapshot.installGuidance, close]);

  return (
    <>
      {activeDialog === "drafts" ? (
        <OpenDraftsDialog entryPoint={draftsEntryPoint} onClose={close} />
      ) : null}
      <AboutDetailsDialog
        open={activeDialog === "about-details"}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        support={support}
      />
      <LogsChooserDialog
        open={activeDialog === "logs"}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        support={support}
      />
      {activeDialog === "open-epic-in-new-window" ? (
        <OpenEpicInNewWindowDialog
          open
          onOpenChange={(open) => {
            if (!open) close();
          }}
          close={close}
          flow={openEpicInNewWindowFlow}
        />
      ) : null}
      <UpdateDialogs>
        {activeDialog === "install-guidance" &&
        appUpdateSnapshot.installGuidance !== null ? (
          <InstallGuidanceDialog
            open
            onOpenChange={(open) => {
              if (!open) close();
            }}
            guidance={appUpdateSnapshot.installGuidance}
          />
        ) : null}
        {/*
          Routed through `ConfirmDestructiveDialog` rather than a hand-rolled
          footer: the primitive orders Cancel first and is safe by construction.
          `appUpdates.bridge` is resolved here rather than carried through the
          store so the confirm path calls the same bridge every other update
          action uses.
        */}
        {activeDialog === "update-unsynced-confirm" &&
        updateUnsyncedEpics.length > 0 &&
        appUpdates.bridge !== null ? (
          <ConfirmDestructiveDialog
            blockedReason={null}
            open
            onOpenChange={(open) => {
              if (!open) close();
            }}
            title="Install update and discard unsaved work?"
            description={describeUnsyncableWork(updateUnsyncedEpics)}
            cascadeSummary={null}
            actionLabel="Install and discard"
            isPending={false}
            onConfirm={() => {
              const bridge = appUpdates.bridge;
              if (bridge === null) return;
              const requestId = mainUpdateRequestId.current;
              if (requestId !== null && mainUpdatePromptBridge !== null) {
                mainUpdateRequestId.current = null;
                close();
                void mainUpdatePromptBridge
                  .respondToQuitRequest({
                    requestId,
                    decision: "userConfirmedDiscard",
                  })
                  .catch((error: unknown) => {
                    appLogger.error(
                      "[app-update] failed to send confirmation",
                      {},
                      error,
                    );
                  });
                return;
              }
              confirmAppUpdateInstall(bridge);
            }}
          />
        ) : null}
      </UpdateDialogs>
      <UnsyncedEpicMoveDialog flow={openEpicInNewWindowFlow} />
    </>
  );
}

/**
 * The card that asks for a newer app opens both update dialogs and stays up.
 * A card drawn while one is open takes the window's focus, so the dialog is
 * mounted again and lands above it.
 */
function UpdateDialogs(props: { readonly children: ReactNode }): ReactNode {
  const card = useAppUpdateCard();
  return (
    <WindowPromptDialogs key={card.count} promptDrawn={card.drawn}>
      {props.children}
    </WindowPromptDialogs>
  );
}

/**
 * Reads the shown task and the computer only while the dialog is open. The host
 * of all these dialogs is mounted for the window's life, and read there they
 * would draw it at every task switch.
 */
function OpenDraftsDialog(props: {
  readonly entryPoint: DraftsDialogEntryPoint;
  readonly onClose: () => void;
}): ReactNode {
  const hostId = useEffectiveHostId();
  const activeEpicId = useActiveEpicId();
  return (
    <DraftsDialog
      hostId={hostId}
      entryPoint={props.entryPoint}
      activeEpicId={activeEpicId}
      onClose={props.onClose}
    />
  );
}

/**
 * Names tasks with work a restart would lose, including detached buffers and
 * pictures that are still saving.
 */
function describeUnsyncableWork(
  epics: ReadonlyArray<{ readonly title: string }>,
): string {
  const titles = epics.map((epic) => epic.title).join(", ");
  const subject =
    epics.length === 1
      ? "1 task has changes"
      : `${epics.length} tasks have changes`;
  return `${subject} that are not saved. Installing restarts Traycer and discards them: ${titles}.`;
}
