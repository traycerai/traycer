import { useMemo, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { RateLimitPopover } from "@/components/layout/header/rate-limit-popover";
import { useScopedHostBinding } from "@/components/settings/host-scope/use-scoped-host-binding";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { useRateLimitResolveHostScope } from "@/hooks/rate-limits/use-rate-limit-host-scope";
import { useRateLimitProfileSelection } from "@/hooks/rate-limits/use-rate-limit-profile-selection";
import { HostRuntimeContext, useHostBinding } from "@/lib/host";
import type { ComputerClient } from "../../../../client";
import { useNavigator } from "../../../shell/navigator";
import { Note, Pending } from "../../controls";
import { useEnvironments } from "../../environments";
import { SettingsFrameProvider, type SettingsFrame } from "../../frame";
import { InPlaceOverlay } from "../render/ui/overlays";
import { ReferenceRuntime, ReferenceScope } from "../runtime";

/** Every account's usage limits on a computer the person picks. A sheet's body. */
export function UsageLimits({ computer }: { computer: ComputerClient }) {
  const frame = useFrame(computer);
  return (
    <SettingsFrameProvider value={frame}>
      <ReferenceRuntime />
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
      >
        {computer.remote === null ? (
          <Note>Sign in to see your usage limits.</Note>
        ) : (
          <ReferenceScope
            pending={
              <Pending
                label="usage limits"
                reading={{ failed: false, refresh: async () => {} }}
              />
            }
          >
            <Watched />
          </ReferenceScope>
        )}
      </ScrollView>
    </SettingsFrameProvider>
  );
}

/** Its pages and sheets open in the app around it, and carry its frame along. */
function useFrame(computer: ComputerClient): SettingsFrame {
  const go = useNavigator();
  const environments = useEnvironments(computer, computer.name);
  return useMemo(() => {
    const within = (body: ReactNode) => () => (
      <SettingsFrameProvider value={frame}>{body}</SettingsFrameProvider>
    );
    const frame: SettingsFrame = {
      computer,
      remote: computer.remote,
      account: computer.accountReads ?? null,
      hostName: computer.name,
      environments,
      open: (section) => {
        go.dismissAll();
        go.openSettings(section);
      },
      push: ({ title, body }) => go.push({ title, render: within(body) }),
      present: ({ title, body, detents }) =>
        go.present({ title, detents, render: within(body) }),
      back: () => go.back(),
      close: () => go.back(),
      switchHost: () => go.switchComputer(),
      signOut: () => go.signOut(),
      startTask: () => go.newTask(null),
    };
    return frame;
  }, [go, computer, environments]);
}

/** The computer whose limits show. Picking one here moves nothing else. */
function Watched() {
  const { scope, hasExplicitPick } = useRateLimitResolveHostScope();
  const scoped = useScopedHostBinding(scope);
  const around = useHostBinding();
  return (
    <HostRuntimeContext.Provider value={scoped ?? around}>
      <Limits scope={scope} hasExplicitPick={hasExplicitPick} />
    </HostRuntimeContext.Provider>
  );
}

function Limits({
  scope,
  hasExplicitPick,
}: {
  scope: HostScope;
  hasExplicitPick: boolean;
}) {
  const profileSelection = useRateLimitProfileSelection(scope.hostId);
  return (
    <View>
      <InPlaceOverlay>
        <RateLimitPopover
          onClose={() => {}}
          profileSelection={profileSelection}
          scope={scope}
          hasExplicitPick={hasExplicitPick}
          side="bottom"
          align="end"
        />
      </InPlaceOverlay>
    </View>
  );
}
