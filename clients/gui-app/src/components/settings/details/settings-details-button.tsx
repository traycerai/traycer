import "@/components/settings/details/environment-details-providers";
import {
  beginEnvironmentCloudAnswers,
  beginEnvironmentCloudOperation,
  useEnvironmentCloud,
  useEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import { useState, type ReactNode } from "react";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  DetailsDrawer,
  type DetailsItemRetry,
  type DetailsTab,
} from "@/components/settings/details/details-drawer";
import { getDetailsProvider } from "@/lib/settings-details-entry";
import { useDetailsRecovery } from "@/components/settings/details/use-details-recovery";
import { useSecretRemovalRetry } from "@/components/settings/details/use-secret-removal-retry";
import { serializeDetailsExport } from "@/components/settings/details/details-export";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useHostBinding, useHostClient } from "@/lib/host";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { saveBlobToDisk } from "@/lib/files/save-blob-to-disk";
import { settingsDetailsQueryKeys } from "@/lib/query-keys/settings-details-query-keys";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import type { DetailsSubject } from "@/lib/settings-details-entry";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useAuthStore } from "@/stores/auth/auth-store";

const DETAILS_LOAD_FAILED = "Couldn't load details.";

const NO_ITEM_RETRY: DetailsItemRetry = {
  onRetry: () => {},
  pending: false,
  error: null,
};

/** Mounted only while open: no previous reader's evidence is rendered on open. */
function DetailsSession(props: {
  readonly subject: DetailsSubject;
  readonly title: string;
  readonly controls: ReactNode;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialTab: DetailsTab;
}): ReactNode {
  const client = useHostClient();
  const auth = useHostBinding()?.auth ?? null;
  const hostId = useReactiveHostReadiness(client).hostId;
  const environmentCloud = useEnvironmentCloud();
  const handOver = useEnvironmentHandOver();
  const queryClient = useQueryClient();
  const runner = useRunnerHostOrNull();
  const recovery = useDetailsRecovery();
  const itemRetry = useSecretRemovalRetry();
  const viewerUserId = useCloudChatViewerId();
  const ownHostId = useReactiveLocalHostId();
  const [selected, setSelected] = useState<{
    readonly subject: DetailsSubject;
    readonly title: string;
  } | null>(null);
  const subject = selected?.subject ?? props.subject;
  const title = selected?.title ?? props.title;
  const load = async () => {
    const provider = getDetailsProvider(subject.kind);
    if (provider === null)
      throw new Error("Details are unavailable. Update Traycer and try again.");
    return provider(subject, {
      auth,
      environmentCloud: beginEnvironmentCloudOperation(
        environmentCloud,
        handOver,
      ),
      environmentAnswers: beginEnvironmentCloudAnswers(environmentCloud),
      queryClient,
      ownHostId,
    });
  };
  const entry = useQuery(
    queryOptions({
      queryKey: settingsDetailsQueryKeys.entry(
        hostId,
        subject,
        viewerUserId,
        ownHostId,
      ),
      meta: signInReadMeta(viewerUserId, null),
      queryFn: load,
      staleTime: 0,
      gcTime: 0,
      retry: false,
      refetchOnMount: "always",
      refetchOnWindowFocus: "always",
      enabled: viewerUserId.length > 0,
    }),
  );
  const exportDiagnostics = useMutation({
    mutationKey: settingsDetailsQueryKeys.export(subject),
    mutationFn: async () => {
      if (entry.data === undefined) return;
      const exported = await entry.data.exportDiagnostics();
      if (
        (useAuthStore.getState().contextMetadata?.userId ?? "") !== viewerUserId
      ) {
        throw new Error("Sign in again to save diagnostics.");
      }
      await saveBlobToDisk(
        new Blob([serializeDetailsExport(exported)], {
          type: "application/json",
        }),
        "traycer-settings-diagnostics.json",
        runner?.fileSave ?? null,
      );
    },
  });
  // A failed read says so in one line; a failed export keeps its own words.
  let error: string | null = exportDiagnostics.error?.message ?? null;
  if (entry.error !== null) error = DETAILS_LOAD_FAILED;
  return (
    <DetailsDrawer
      entry={entry.isFetching ? null : (entry.data ?? null)}
      title={title}
      open
      onOpenChange={props.onOpenChange}
      loading={entry.isPending || entry.isFetching}
      error={error}
      exportPending={exportDiagnostics.isPending}
      recoveryPending={recovery.pending}
      onExport={() => exportDiagnostics.mutate()}
      onRetry={() => {
        exportDiagnostics.reset();
        void entry.refetch();
      }}
      onRecover={recovery.recover}
      onSubjectSelect={(nextSubject, nextTitle) => {
        exportDiagnostics.reset();
        setSelected({ subject: nextSubject, title: nextTitle });
      }}
      itemRetry={itemRetry}
      // The controls act on the subject it opened for, not a selected item.
      controls={selected === null ? props.controls : null}
      initialTab={props.initialTab}
      onBack={
        selected === null
          ? null
          : () => {
              exportDiagnostics.reset();
              setSelected(null);
            }
      }
    />
  );
}

/**
 * The subject's own actions alone, while the subject is not known (its
 * environment not yet, or not, looked up): an action never waits on a lookup
 * only the diagnostics need.
 */
function DetailsControlsSession(props: {
  readonly title: string;
  readonly controls: ReactNode;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  return (
    <DetailsDrawer
      entry={null}
      title={props.title}
      open
      onOpenChange={props.onOpenChange}
      loading={false}
      error={null}
      exportPending={false}
      recoveryPending={false}
      onExport={() => {}}
      onRetry={() => {}}
      onRecover={() => {}}
      onSubjectSelect={() => {}}
      itemRetry={NO_ITEM_RETRY}
      controls={props.controls}
      onBack={null}
      initialTab="status"
    />
  );
}

/**
 * The common entry point, also used by notification and sandbox surfaces.
 * `subject` null shows only `controls`, and the diagnostics once it is known.
 */
export function SettingsDetailsDialog(props: {
  readonly subject: DetailsSubject | null;
  readonly title: string;
  /** The subject's own actions, shown under its status; `null` for none. */
  readonly controls: ReactNode;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The tab it opens on; Export diagnostics needs the subject's status. */
  readonly initialTab: DetailsTab;
}): ReactNode {
  if (!props.open) return null;
  if (props.subject === null)
    return (
      <DetailsControlsSession
        title={props.title}
        controls={props.controls}
        onOpenChange={props.onOpenChange}
      />
    );
  return (
    <DetailsSession
      subject={props.subject}
      title={props.title}
      controls={props.controls}
      onOpenChange={props.onOpenChange}
      initialTab={props.initialTab}
    />
  );
}

export function SettingsDetailsButton(props: {
  readonly subject: DetailsSubject | null;
  readonly title: string;
  readonly controls: ReactNode;
}): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => setOpen(true)}
      >
        Details
      </Button>
      <SettingsDetailsDialog
        subject={props.subject}
        title={props.title}
        controls={props.controls}
        open={open}
        onOpenChange={setOpen}
        initialTab="status"
      />
    </>
  );
}
