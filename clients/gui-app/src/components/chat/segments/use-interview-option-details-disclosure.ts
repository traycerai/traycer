import { useCallback, useId, useState } from "react";

export interface InterviewOptionDetailsDisclosure {
  readonly regionId: string;
  readonly expanded: boolean;
  readonly toggle: () => void;
}

/**
 * Radix skips hover previews for touch pointers. Use the same click
 * handler to pin details inline for clicks and taps. The hook lives
 * here to satisfy `react-refresh/only-export-components`.
 */
export function useInterviewOptionDetailsDisclosure(): InterviewOptionDetailsDisclosure {
  const regionId = useId();
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((open) => !open), []);
  return { regionId, expanded, toggle };
}
