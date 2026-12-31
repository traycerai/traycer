import { useCallback, useId, useState } from "react";

export interface InterviewOptionDetailsDisclosure {
  readonly regionId: string;
  readonly expanded: boolean;
  readonly toggle: () => void;
}

/**
 * Radix tooltips cannot open on touch. Let clicks and taps pin details
 * inline on every device and keep hover for previews. The hook lives here
 * to satisfy `react-refresh/only-export-components`.
 */
export function useInterviewOptionDetailsDisclosure(): InterviewOptionDetailsDisclosure {
  const regionId = useId();
  const [expanded, setExpanded] = useState(false);
  const toggle = useCallback(() => setExpanded((open) => !open), []);
  return { regionId, expanded, toggle };
}
