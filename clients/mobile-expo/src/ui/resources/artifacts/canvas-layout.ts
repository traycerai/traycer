import {
  fullscreenBoardSequence,
  canvasPageItems,
} from "@/components/canvas-artifact/canvas-model";
import { RecordsCanvasLayoutStore } from "@/components/canvas-artifact/records-canvas-layout-store";
import { readDoorReason } from "@traycer/protocol/framework/door-reason";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import {
  allowsHostUpdateGuidance,
  describeVersionSkew,
} from "@/lib/host/version-skew-copy";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { Remote } from "../../../live/directory/rpc";
import type { CanvasItems } from "./viewer/protocol";

export interface CanvasFailure {
  readonly message: string;
  readonly retry: boolean;
}

function failureOf(
  reason: StreamCloseReason | null,
  hostId: string,
): CanvasFailure {
  const other = { message: "Couldn’t open this canvas.", retry: true };
  if (reason?.kind !== "fatalError") return other;
  const { code, upgradeGuidance, doorReason } = reason.details;
  if (code === "INCOMPATIBLE") {
    const skew = describeVersionSkew({
      hostAppVersion: null,
      clientAppVersion: null,
      guidance: upgradeGuidance,
    });
    return {
      message:
        skew.direction === "host-outdated" && !allowsHostUpdateGuidance(hostId)
          ? "This canvas isn’t available in the cloud yet."
          : skew.title,
      retry: false,
    };
  }
  const refused = code === "FORBIDDEN" || code === "EPIC_ACCESS_DENIED";
  if (!refused && code !== "UNAUTHORIZED") return other;
  const door = readDoorReason(doorReason);
  if (
    reason.signInVerdict ||
    door === "token_expired" ||
    door === "session_revoked"
  )
    return { message: "Sign in again to open this canvas.", retry: false };
  return refused || door === "membership_removed"
    ? { message: "You don’t have access to this canvas.", retry: false }
    : {
        message:
          "Couldn’t verify access to this canvas. Check your sign-in and try again.",
        retry: true,
      };
}

export interface CanvasLayout {
  /** `null` until the computer has answered. */
  readonly layout: CanvasLayoutSnapshot | null;
  readonly failure: CanvasFailure | null;
}

const nothing = (): (() => void) => () => undefined;

/** A canvas's live layout, through the web app's own store. */
export function useCanvasLayout(
  store: RecordsCanvasLayoutStore | null,
  hostId: string,
): CanvasLayout {
  const state = useSyncExternalStore(
    store?.subscribe ?? nothing,
    store?.getSnapshot ?? (() => null),
  );
  const failed = store?.openFailure() ?? null;
  return {
    layout: state !== null && store?.isReady() === true ? state.layout : null,
    failure: failed && failureOf(failed.reason, hostId),
  };
}

export function useCanvasStore(
  remote: Remote,
  epicId: string,
  artifactId: string,
): RecordsCanvasLayoutStore | null {
  const [store, setStore] = useState<RecordsCanvasLayoutStore | null>(null);
  useEffect(() => {
    const opened = new RecordsCanvasLayoutStore(epicId, artifactId);
    opened.setPeer({ hostId: remote.hostId, client: remote.streamClient });
    setStore(opened);
    return () => {
      opened.leave();
      opened.dispose();
    };
  }, [remote, epicId, artifactId]);
  return store;
}

export function pageItems(
  layout: CanvasLayoutSnapshot,
  page: string,
  files: ReadonlySet<string>,
): CanvasItems {
  return {
    ...canvasPageItems(layout, page, files),
    paths: fullscreenBoardSequence(layout),
  };
}
