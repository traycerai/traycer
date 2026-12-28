import { useEffect, useState } from "react";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import { lastNCalendarDays } from "@/lib/usage-analytics/day-window";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";

export interface ViewerLocalDay {
  readonly date: string;
  readonly timezone: string;
}

const LOCAL_DAY_CHECK_INTERVAL_MS = 60_000;

function readViewerLocalDay(): ViewerLocalDay {
  const timezone = getViewerTimeZone();
  const date = lastNCalendarDays(1, timezone, Date.now())[0] ?? "";
  return { date, timezone };
}

/**
 * Tracks the viewer's current local calendar date and IANA timezone, checking
 * every minute while visible, on hide-to-show resume, and on window focus.
 * State updates only when the local date or timezone changes.
 */
export function useViewerLocalDay(): ViewerLocalDay {
  const [day, setDay] = useState<ViewerLocalDay>(readViewerLocalDay);
  useEffect(() => {
    const sync = (): void => {
      const next = readViewerLocalDay();
      setDay((current) =>
        current.date === next.date && current.timezone === next.timezone
          ? current
          : next,
      );
    };
    const stopInterval = startVisibleInterval({
      tick: sync,
      intervalMs: LOCAL_DAY_CHECK_INTERVAL_MS,
      fireOnShow: true,
    });
    window.addEventListener("focus", sync);
    return () => {
      stopInterval();
      window.removeEventListener("focus", sync);
    };
  }, []);
  return day;
}
