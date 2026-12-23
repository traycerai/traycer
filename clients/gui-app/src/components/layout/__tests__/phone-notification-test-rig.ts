import { QueryClient } from "@tanstack/react-query";
import { vi, type Mock } from "vitest";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import {
  doubleFor,
  type PushPermissionDouble,
} from "@/components/settings/panels/__tests__/push-permission-double";
import { runnerQueryKeys } from "@/lib/query-keys/runner-mutation-keys";

export interface PhoneNotificationRig {
  readonly show: Mock<IRunnerHost["notifications"]["show"]>;
  readonly queryClient: QueryClient;
  readonly runnerHost: IRunnerHost;
  readonly push: PushPermissionDouble;
}

export function createPhoneNotificationRig(options: {
  readonly userId: string;
  readonly permission: "granted" | "denied";
  readonly muted: ReadonlyArray<"failure" | "info">;
  readonly readsHeld: boolean;
  readonly cachedMuted: ReadonlyArray<"failure" | "info"> | null;
  readonly rejectReread: boolean;
  readonly appIconBadge: IRunnerHost["appIconBadge"];
}): PhoneNotificationRig {
  const push = doubleFor(options.permission);
  push.setAccount(options.userId);
  push.setStoredMuted(options.muted);
  if (options.readsHeld) push.holdReads();
  let mutedReads = 0;
  const pushPermission = options.rejectReread
    ? {
        ...push.host,
        getMutedSeverities: (_userId: string) => {
          mutedReads += 1;
          return mutedReads === 1
            ? Promise.resolve(options.muted)
            : Promise.reject(new Error("Push mute reread failed"));
        },
      }
    : push.host;
  const base = createFakeRunnerHost({});
  const show = vi.fn<IRunnerHost["notifications"]["show"]>(() =>
    Promise.resolve("presented"),
  );
  const runnerHost = createFakeRunnerHost({
    pushPermission,
    notifications: { ...base.notifications, show },
    appIconBadge: options.appIconBadge,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (options.cachedMuted !== null) {
    queryClient.setQueryData(
      runnerQueryKeys.pushMutedSeverities(options.userId),
      options.cachedMuted,
    );
  }
  return { show, queryClient, runnerHost, push };
}
