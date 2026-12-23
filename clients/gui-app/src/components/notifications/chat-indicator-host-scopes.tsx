import type { ReactNode } from "react";
import {
  ChatIndicatorAttestedContext,
  ChatIndicatorFreshHostsContext,
} from "@/components/notifications/chat-indicator-fresh-hosts-context";
import { NotificationIndicatorsProvider } from "@/components/notifications/notification-indicators-provider";
import {
  useChatIndicatorHostScopes,
  type ChatIndicatorHostScopesProps,
} from "@/components/notifications/use-chat-indicator-host-scopes";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";

export function ChatIndicatorScopesProvider(props: {
  readonly value: {
    readonly indicators: SurfaceNotificationIndicators;
    readonly attested: SurfaceNotificationIndicators;
    readonly freshHosts: Readonly<Record<string, boolean>>;
  };
  readonly children: ReactNode;
}): ReactNode {
  return (
    <ChatIndicatorFreshHostsContext.Provider value={props.value.freshHosts}>
      <ChatIndicatorAttestedContext.Provider value={props.value.attested}>
        <NotificationIndicatorsProvider indicators={props.value.indicators}>
          {props.children}
        </NotificationIndicatorsProvider>
      </ChatIndicatorAttestedContext.Provider>
    </ChatIndicatorFreshHostsContext.Provider>
  );
}

export function ChatIndicatorHostScopes(
  props: ChatIndicatorHostScopesProps & { readonly children: ReactNode },
): ReactNode {
  const value = useChatIndicatorHostScopes(props);
  return (
    <ChatIndicatorScopesProvider value={value}>
      {props.children}
    </ChatIndicatorScopesProvider>
  );
}
