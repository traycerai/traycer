import { screen, within } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  HostReadinessControllerContext,
  useHostReadinessController,
} from "@/components/layout/host-readiness-controller-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { acquireDraftMirrorSession } from "@/lib/drafts/draft-mirror-coordinator";
import {
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

export function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

export function landingTab(
  overrides: Partial<LandingDraftTab> & { readonly id: string },
): LandingDraftTab {
  return {
    content: typed(`landing ${overrides.id}`),
    selection: null,
    lastTouchedAt: 1_000,
    settings: null,
    workspace: { folders: [], folderInfoByPath: {}, primaryPath: null },
    adoption: { state: "unadopted" },
    hostRevision: 0,
    generation: 1,
    syncedGeneration: 0,
    ownerHostId: null,
    origin: null,
    supersedes: null,
    publication: null,
    confirmedHostBlobHashes: [],
    closed: true,
    returnedSandbox: null,
    accountFollowsDefault: false,
    namedHostId: null,
    ...overrides,
  };
}

/** A mirror session for `hostId` whose host records each `drafts.delete`. */
export function mountDraftSession(hostId: string, deletes: string[]): void {
  const client = withDraftTestRequestMethods({
    request: (method: string, params: { readonly draftId: string }) => {
      if (method === "drafts.delete") {
        deletes.push(params.draftId);
        return Promise.resolve({ deleted: true });
      }
      return Promise.resolve({
        drafts: [],
        tombstones: [],
        snapshotSeq: 0,
        scopeId: null,
      });
    },
  });
  acquireDraftMirrorSession({
    hostId,
    client: client as never,
    streamClient: fakeDraftStreamClient(),
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
}

export function HostStarting(props: {
  readonly starting: boolean;
  readonly children: ReactNode;
}) {
  const base = useHostReadinessController();
  return createElement(
    HostReadinessControllerContext.Provider,
    { value: { ...base, startPageAwaitingHost: props.starting } },
    createElement(TooltipProvider, null, props.children),
  );
}

export function deleteButtonOf(draftId: string): HTMLElement {
  const row = screen
    .getAllByRole("option")
    .find((option) => option.dataset.draftRowId === draftId);
  if (row === undefined) {
    throw new Error(`expected the ${draftId} row to render`);
  }
  return within(row).getByRole("button", { name: "Delete draft" });
}

export function storedDraftIds(): ReadonlyArray<string> {
  return useLandingDraftStore.getState().drafts.map((draft) => draft.id);
}
