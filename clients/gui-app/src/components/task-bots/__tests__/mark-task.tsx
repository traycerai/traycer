import type { ReactNode } from "react";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/** The surrounding task session of a surface, as the open task provides it. */
export function MarkTask(props: {
  readonly handle: OpenEpicStoreHandle;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <EpicSessionContext.Provider value={props.handle}>
      {props.children}
    </EpicSessionContext.Provider>
  );
}
