import { useLayoutEffect, useState, type ReactNode } from "react";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import type { SurfaceNotificationIndicators } from "@/stores/notifications/notification-indicator-state";

interface NotificationIndicatorsProviderProps {
  readonly indicators: SurfaceNotificationIndicators;
  readonly children: ReactNode;
}

/**
 * Publish through a stable store in a layout effect so affected readers
 * update before paint.
 */
export function NotificationIndicatorsProvider(
  props: NotificationIndicatorsProviderProps,
): ReactNode {
  const [store] = useState(() =>
    createNotificationIndicatorsStore(props.indicators),
  );
  const { indicators } = props;
  useLayoutEffect(() => {
    store.setState(indicators, true);
  }, [store, indicators]);
  return (
    <NotificationIndicatorsContext.Provider value={store}>
      {props.children}
    </NotificationIndicatorsContext.Provider>
  );
}
