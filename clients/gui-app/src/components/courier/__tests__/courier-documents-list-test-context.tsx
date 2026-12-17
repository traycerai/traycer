import type { ReactNode } from "react";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  DOCUMENT_HOST_ID,
  type DocumentTaskSession,
} from "./courier-documents-list-test-data";

export function DocumentTaskContext(props: {
  readonly session: DocumentTaskSession;
  readonly children: ReactNode;
}): ReactNode {
  handleHostIds.set(props.session.handle, DOCUMENT_HOST_ID);
  return (
    <EpicSessionContext value={props.session.handle}>
      <EpicViewTabContext value={props.session.tabId}>
        <TabHostContext value={DOCUMENT_HOST_ID}>
          {props.children}
        </TabHostContext>
      </EpicViewTabContext>
    </EpicSessionContext>
  );
}
