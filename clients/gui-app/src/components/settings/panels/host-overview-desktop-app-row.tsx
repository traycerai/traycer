import type { ReactNode } from "react";
import {
  HostOverviewUpdateRow,
  type UpdateRowSnapshot,
} from "@/components/settings/panels/host-overview-update-row";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { requestAppUpdateInstall } from "@/lib/app-update/request-app-update-install";
import {
  trackUpdateDownloadStarted,
  trackUpdateRestartRequested,
} from "@/lib/app-update-analytics";
import type {
  DesktopAppUpdateSnapshot,
  DesktopAppUpdatesBridge,
} from "@/lib/windows/types";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";

interface DesktopAppRowProps {
  readonly bridge: DesktopAppUpdatesBridge;
  readonly snapshot: DesktopAppUpdateSnapshot;
}

export function HostOverviewDesktopAppRow(
  props: DesktopAppRowProps,
): ReactNode {
  const openInstallGuidance = useDesktopDialogStore(
    (state) => state.openInstallGuidance,
  );
  const row = desktopUpdateRow(props, openInstallGuidance);
  return row === null ? null : <HostOverviewUpdateRow {...row} />;
}

function desktopUpdateRow(
  { bridge, snapshot }: DesktopAppRowProps,
  openInstallGuidance: () => void,
): UpdateRowSnapshot | null {
  if (snapshot.currentVersion === "") return null;
  const base = {
    title: "Traycer Desktop",
    subject: "app",
    currentVersion: snapshot.currentVersion,
    latestVersion: snapshot.latestVersion,
    installBlockedReason: snapshot.installBlockedReason,
  } as const;
  const { status } = snapshot;
  if (status === "available" || status === "downloading") {
    const action = {
      kind: "download",
      pending: status === "downloading",
      onClick: () => {
        trackUpdateDownloadStarted("direct_ui");
        void bridge.downloadUpdate();
      },
    } as const;
    return status === "available"
      ? { ...base, status, action }
      : {
          ...base,
          status,
          action,
          installBlockedReason: null,
          downloadProgress: snapshot.downloadProgress,
        };
  }
  if (status !== "ready" && status !== "error") return null;
  if (status === "error" && snapshot.installGuidance === null) {
    return {
      ...base,
      status,
      errorMessage: snapshot.errorMessage,
      action: null,
    };
  }
  const needsGuidance =
    snapshot.installBlockedReason === null && snapshot.installGuidance !== null;
  return {
    ...base,
    status,
    errorMessage: snapshot.errorMessage,
    action: {
      kind: needsGuidance ? "finish" : "restart",
      pending: snapshot.installInFlight,
      onClick: () => {
        if (needsGuidance) {
          Analytics.getInstance().track(
            AnalyticsEvent.UpdateInstallGuidanceOpened,
            { source: "direct_ui" },
          );
          openInstallGuidance();
          return;
        }
        trackUpdateRestartRequested("direct_ui");
        void requestAppUpdateInstall(bridge);
      },
    },
  };
}
