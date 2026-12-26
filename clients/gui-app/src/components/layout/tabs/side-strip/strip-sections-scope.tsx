import type { ReactNode } from "react";
import type { StripItemsSource } from "./strip-item-tabs";
import { StripSectionsContext } from "./strip-sections-context";
import { useStripSections } from "./use-strip-sections";

/**
 * The window's tasks in sections, read once per strip in either view and
 * either placement: the Activity view's rows draw them. Mount it under the
 * strip's `StripNeedsYouScope` and `TabStripIndicatorScope`.
 */
export function StripSectionsScope(props: {
  readonly controller: StripItemsSource;
  readonly children: ReactNode;
}): ReactNode {
  const sections = useStripSections(props.controller);
  return (
    <StripSectionsContext.Provider value={sections}>
      {props.children}
    </StripSectionsContext.Provider>
  );
}
