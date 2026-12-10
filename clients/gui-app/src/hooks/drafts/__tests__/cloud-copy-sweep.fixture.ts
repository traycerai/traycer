import { createElement, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { expect, vi } from "vitest";
import type {
  HostClient,
  IHostQueryInvalidator,
} from "@traycer-clients/shared/host-client/host-client";
import type { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { DraftDocument } from "@traycer/protocol/host";
import type {
  CloudChatSummary,
  ListCloudChatsResponse,
} from "@traycer/protocol/host/epic/cloud-chat";
import {
  host,
  openWindow,
  previous,
  probeCloudDraftId,
  probeCloudHead,
  probeCloudSummary,
  hostDraft,
  replicaOwner,
  savedProjection,
  savedWindowFile,
} from "./draft-mirror-account-switch.fixture";

/** The parts of an opened window these helpers drive. */
export interface DesktopWindow {
  readonly client: HostClient<HostRpcRegistry>;
  readonly transport: FakeStreamClient;
  readonly oldWrite: PromiseWithResolvers<void>;
  readonly rows: () => ReadonlyArray<{ readonly id: string }>;
  readonly serveCloudListing: (listing: CloudListing) => void;
  readonly routeInvalidationsTo: (invalidator: IHostQueryInvalidator) => void;
  readonly answerUpsertsAs: (hostId: string) => void;
  readonly beforeClose: (close: () => void) => void;
  readonly bindAdoptionHost: (hostId: string | null) => void;
  readonly switchAccount: () => void;
  readonly switchBack: () => void;
  readonly attachTransport: (account: string) => FakeStreamClient;
}

type CloudListing = (
  viewer: string | null,
) => ListCloudChatsResponse | Promise<ListCloudChatsResponse>;

export const noHostDrafts = (): DraftDocument[] => [];

/** Account A's cloud lists `summaries`; every other account's lists nothing. */
export function onlyInAccountA(
  summaries: ReadonlyArray<CloudChatSummary>,
): CloudListing {
  return (viewer) => ({ chats: viewer === previous ? [...summaries] : [] });
}

export const emptyCloud: CloudListing = () => ({ chats: [] });

export function rowIds(window: DesktopWindow): string[] {
  return window.rows().map(({ id }) => id);
}

/** The real cloud directory and ingest; only the head's bytes are canned. */
export async function mountCloud(window: DesktopWindow, listing: CloudListing) {
  vi.doMock("@/lib/drafts/cloud-draft-reader", () => ({
    readCloudDraft: () =>
      Promise.resolve({ kind: "ok", record: probeCloudHead }),
  }));
  const { QueryClientProvider } = await import("@tanstack/react-query");
  const { createAppQueryClient } = await import("@/lib/query-client");
  const { createHostQueryInvalidator } =
    await import("@/lib/host/query-invalidator");
  const { useCloudDraftsDirectory } =
    await import("@/hooks/drafts/use-cloud-drafts-directory");
  const { useCloudDraftsIngest } =
    await import("@/hooks/drafts/use-cloud-drafts-ingest");
  const queryClient = createAppQueryClient();
  window.routeInvalidationsTo(createHostQueryInvalidator(queryClient));
  window.serveCloudListing(listing);
  const view = renderHook(
    () => {
      useCloudDraftsIngest(window.client, host.hostId);
      return useCloudDraftsDirectory(window.client, host.hostId);
    },
    {
      wrapper: (props: { readonly children: ReactNode }) =>
        createElement(
          QueryClientProvider,
          { client: queryClient },
          props.children,
        ),
    },
  );
  window.beforeClose(() => {
    view.unmount();
    queryClient.clear();
  });
  return { queryClient, directory: () => view.result.current };
}

export async function changeAccount(window: DesktopWindow, account: string) {
  if (account === previous) window.switchBack();
  else window.switchAccount();
  const transport = window.attachTransport(account);
  await vi.waitFor(() => expect(transport.sessions).toHaveLength(1));
}

/**
 * A window under account A takes `summaries` from the cloud and saves them.
 * Returns that window and the window file's rows as a relaunch reads them.
 */
export async function saveCloudCopies(
  summaries: ReadonlyArray<CloudChatSummary>,
) {
  const file = await savedWindowFile();
  const window = await openWindow(
    previous,
    { ...savedProjection, landingDrafts: [] },
    noHostDrafts,
    file.projectInto("third"),
  );
  await mountCloud(window, onlyInAccountA(summaries));
  await vi.waitFor(() =>
    expect(rowIds(window)).toEqual(
      summaries.map(({ identity }) => identity.chatId).sort(),
    ),
  );
  const savedRows = async () => {
    await window.flushProjection();
    return (await file.readWindows()).landingProjection("third");
  };
  const persisted = await savedRows();
  expect(persisted.landingDrafts.map(({ cloudCopy }) => cloudCopy)).toEqual(
    summaries.map(() => true),
  );
  return { file, window, persisted, savedRows };
}

export const savedCloudCopy = () => saveCloudCopies([probeCloudSummary]);

export const controlCopyId = "cloud-control";
/** A second cloud copy, owned by a computer no test mounts. */
export const controlSummary: CloudChatSummary = {
  ...probeCloudSummary,
  identity: { ...probeCloudSummary.identity, chatId: controlCopyId },
  ownerHostId: "control-owner",
  headSha256: "cd".repeat(32),
};

/** A frame from the window's own computer carrying its copy of the probe draft. */
export async function deliverHostCopy(
  window: DesktopWindow,
  draft: DraftDocument,
) {
  await act(() => {
    window.transport.sessions[0]?.emit(
      {
        kind: "upsert",
        hasBinaryPayload: false,
        storeSeq: 2,
        draftId: probeCloudDraftId,
        revision: draft.revision,
        draft,
      },
      null,
    );
    return Promise.resolve();
  });
}

/** A landing draft as the computer that owns it holds it. */
export function ownerCopy(id: string, revision: number, text: unknown) {
  const draft = hostDraft(id);
  return {
    ...draft,
    revision,
    ownerHostId: replicaOwner,
    adoption: { state: "adopted", hostId: replicaOwner },
    portable: { ...draft.portable, content: text },
  } as DraftDocument;
}

export async function storeRow(id: string) {
  const { useLandingDraftStore } =
    await import("@/stores/home/landing-draft-store");
  return useLandingDraftStore.getState().drafts.find((row) => row.id === id);
}
