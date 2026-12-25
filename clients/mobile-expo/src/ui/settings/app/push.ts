import { getIosPushNotificationServiceEnvironmentAsync } from "expo-application";
import { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";
import type {
  IPushPermissionHost,
  PushPermissionState,
  PushRegistrationState,
  PushSeverity,
} from "@traycer-clients/shared/platform/runner-host";
import { serverSendsHere } from "../../../native/push/registration";
import { useReading } from "../controls";

export interface PushStatus {
  /** False where Traycer's server or Apple cannot reach this build. */
  readonly inBuild: boolean;
  readonly permission: PushPermissionState;
  readonly registration: PushRegistrationState;
  readonly muted: readonly PushSeverity[];
}

async function readPush(
  host: IPushPermissionHost,
  userId: string,
): Promise<PushStatus> {
  const [environment, permission, muted] = await Promise.all([
    !serverSendsHere
      ? null
      : Platform.OS === "ios"
        ? getIosPushNotificationServiceEnvironmentAsync()
        : "production",
    host.get(),
    host.getMutedSeverities(userId),
  ]);
  return {
    inBuild: environment !== null,
    permission,
    registration: host.getRegistrationState(),
    muted,
  };
}

/** This phone's push permission, registration and muted kinds. */
export function usePush(host: IPushPermissionHost, userId: string) {
  const reading = useReading(`push/${userId}`, () => readPush(host, userId));
  const [saving, setSaving] = useState(false);
  const { refresh } = reading;
  useEffect(() => {
    const subscription = host.onChange(() => void refresh());
    return () => subscription.dispose();
  }, [host, refresh]);
  const setMuted = useCallback(
    async (muted: readonly PushSeverity[]) => {
      setSaving(true);
      try {
        await host.setMutedSeverities(userId, muted);
        await refresh();
      } finally {
        setSaving(false);
      }
    },
    [host, userId, refresh],
  );
  return { reading, saving, setMuted };
}
