import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createTwoFilesPatch } from "diff";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatRelativeTimestamp } from "@/lib/relative-time";
import { formatCredits } from "@/lib/sandboxes/sandbox-pricing";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { useSandboxSetupVersionAction } from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import {
  useSandboxSetupData,
  useSandboxSetupIdentity,
  useSandboxSetupVersion,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type {
  SandboxSetupRepository,
  SandboxSetupSettings,
  SandboxSetupTarget,
} from "./sandbox-setup-account";
import { SetupCode } from "./sandbox-setup-cards";
import { SandboxSetupVersionCard } from "./sandbox-setup-version-card";
import { SandboxSetupSettingsStart } from "./sandbox-setup-settings-start";

interface SetupSettingsProps {
  readonly target: SandboxSetupTarget;
  readonly payerName: string;
  readonly onNewTask: ((agent: ChatRunSettings) => void) | null;
}

type SettingsReviewEntry = SandboxSetupSettings["waiting"][number];

export function SandboxSetupSettingsSection(props: SetupSettingsProps) {
  const { target } = props;
  const data = useSandboxSetupData(target);
  if (data.kind === "error") return <p role="alert">Could not load setup.</p>;
  if (data.kind !== "active") return null;
  return (
    <SetupSettingsBody
      {...props}
      settings={data.settings}
      builds={data.builds.filter((build) => build.os === target.os)}
    />
  );
}

function SetupSettingsBody(
  props: SetupSettingsProps & {
    readonly settings: SandboxSetupSettings;
    readonly builds: readonly SandboxSetupBuild[];
  },
) {
  const { target, settings, builds } = props;
  const [review, setReview] = useState<SettingsReviewEntry | null>(null);
  const { rebuild, useBuild } = useSandboxSetupBuildActions(target, settings);
  const runningBuild = findRunningBuild(settings, builds);
  const now = useNowMs(30_000);

  return (
    <section className="grid min-w-0 gap-3">
      <SetupSettingsHeader
        os={target.os}
        runningBuild={runningBuild}
        now={now}
        approvalNumber={
          settings.canEdit ? settings.approved?.approvalNumber : undefined
        }
        onRebuild={rebuild.mutate}
        rebuildPending={rebuild.isPending}
        onNewTask={props.onNewTask}
      />
      <SettingsWaiting
        target={target}
        settings={settings}
        onReview={setReview}
      />
      <div className="grid min-w-0 items-start gap-3 md:grid-cols-2">
        {settings.approved === null ||
        settings.approved.script === null ? null : (
          <SettingsCard title="Script" action={null}>
            <SetupCode>{settings.approved.script}</SetupCode>
          </SettingsCard>
        )}
        {builds.length === 0 ? null : (
          <SettingsCard title="History" action={null}>
            <ul className="divide-y">
              {builds.map((build) => (
                <BuildHistoryRow
                  key={build.buildId}
                  build={build}
                  now={now}
                  history={settings.history}
                  inUse={build.buildId === runningBuild?.buildId}
                  payerName={props.payerName}
                  canEdit={settings.canEdit}
                  useBuild={() => useBuild.mutate(build.buildId)}
                  pending={useBuild.isPending}
                />
              ))}
            </ul>
          </SettingsCard>
        )}
      </div>
      <SandboxSetupRepositories
        running={settings.running?.repositories ?? []}
        waiting={
          settings.waitingRepositories ??
          settings.waiting.flatMap((entry) => entry.repositories)
        }
        failed={failedSetupRepositories(settings, builds)}
      />
      {review === null ? null : (
        <SettingsReview
          target={target}
          settings={settings}
          entry={review}
          onClose={() => setReview(null)}
        />
      )}
      {rebuild.isError || useBuild.isError ? (
        <p role="alert">Could not save setup.</p>
      ) : null}
    </section>
  );
}

function SetupSettingsHeader(props: {
  readonly os: SandboxSetupTarget["os"];
  readonly runningBuild: SandboxSetupBuild | undefined;
  readonly now: number;
  readonly approvalNumber: number | undefined;
  readonly onRebuild: (approvalNumber: number) => void;
  readonly rebuildPending: boolean;
  readonly onNewTask: SetupSettingsProps["onNewTask"];
}) {
  const { approvalNumber, runningBuild, onNewTask } = props;
  const imageTimestamp = runningBuild?.imageCreatedAt ?? null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="font-semibold">Setup</h2>
      {runningBuild === undefined ? null : (
        <Badge variant="success">Image ready</Badge>
      )}
      <span className="text-ui-xs text-muted-foreground">
        {props.os === "linux" ? "Linux" : "Windows"}
        {imageTimestamp === null
          ? null
          : ` · built ${formatRelativeTimestamp(imageTimestamp, props.now).toLowerCase()}`}
      </span>
      <div className="ms-auto flex flex-wrap gap-2">
        {approvalNumber === undefined ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={props.rebuildPending}
            onClick={() => props.onRebuild(approvalNumber)}
          >
            Rebuild
          </Button>
        )}
        {onNewTask === null ? null : (
          <SandboxSetupSettingsStart onNewTask={onNewTask} />
        )}
      </div>
    </div>
  );
}

function findRunningBuild(
  settings: SandboxSetupSettings,
  builds: readonly SandboxSetupBuild[],
) {
  const running = settings.running;
  if (running === null) return undefined;
  return builds.find(
    (build) =>
      build.state === "built" &&
      build.versionId === running.versionId &&
      build.buildNumber === running.buildNumber &&
      build.approvalNumber === running.approvalNumber,
  );
}

function failedSetupRepositories(
  settings: SandboxSetupSettings,
  builds: readonly SandboxSetupBuild[],
) {
  const approved = settings.approved;
  if (approved === null || approved.versionId === settings.running?.versionId)
    return [];
  const build = builds.find(
    (entry) =>
      entry.versionId === approved.versionId &&
      entry.turnOnCount === settings.setup.turnOnCount,
  );
  if (
    build?.state !== "failed" ||
    build.failureKind === "replaced" ||
    build.failureKind === "stopped"
  )
    return [];
  return approved.repositories;
}

function useSandboxSetupBuildActions(
  target: SandboxSetupTarget,
  settings: SandboxSetupSettings,
) {
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  const { environmentId, os } = target;
  const { turnOnCount } = settings.setup;
  const capturePress = () => {
    if (auth === null) throw new Error("Sign in to rebuild setup.");
    return { auth, cloud: auth.environmentCloud() };
  };
  const invalidate = async (): Promise<void> => {
    await queryClient.invalidateQueries({
      queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
    });
  };
  const rebuild = usePressCapturedMutation(capturePress, {
    mutationKey: sandboxSetupQueryKeys.action(environmentId, "rebuild"),
    mutationFn: async (approvalNumber: number, pressed) => {
      if (!pressed.cloud.onOriginSignIn()) return;
      const result = await pressed.auth.rebuildSandboxSetup(environmentId, {
        os,
        approvalNumber,
        turnOnCount,
      });
      if (result.kind !== "ok") throw new Error("Could not rebuild setup.");
    },
    onSuccess: invalidate,
  });
  const useBuild = usePressCapturedMutation(capturePress, {
    mutationKey: sandboxSetupQueryKeys.action(environmentId, "use-build"),
    mutationFn: async (buildId: string, pressed) => {
      if (!pressed.cloud.onOriginSignIn()) return;
      const result = await pressed.auth.selectSandboxSetupBuild(
        environmentId,
        buildId,
        turnOnCount,
      );
      if (result.kind !== "ok") throw new Error("Could not use this setup.");
    },
    onSuccess: invalidate,
  });
  return { rebuild, useBuild };
}

function SettingsWaiting(props: {
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly onReview: (entry: SettingsReviewEntry) => void;
}) {
  const { target, settings } = props;
  const versionAction = useSandboxSetupVersionAction(
    null,
    target.environmentId,
  );
  if (settings.waiting.length === 0 || !settings.canEdit) return null;
  return (
    <SettingsCard title="Waiting for you" action={null}>
      <ul className="divide-y">
        {settings.waiting.map((entry) => (
          <li
            key={entry.versionId}
            className="flex flex-wrap items-center gap-2 py-2"
          >
            <span className="me-auto">
              Add {repositoryNames(entry.repositories)}
              {entry.author.displayName === null
                ? null
                : ` · proposed by ${entry.author.displayName}`}
            </span>
            <Button
              type="button"
              size="sm"
              onClick={() => props.onReview(entry)}
            >
              Review
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={versionAction.isPending}
              onClick={() =>
                versionAction.mutate({
                  action: "discard",
                  versionId: entry.versionId,
                  turnOnCount: settings.setup.turnOnCount,
                  setupChat: null,
                })
              }
            >
              Discard
            </Button>
          </li>
        ))}
      </ul>
      {versionAction.isError ? <p role="alert">Could not save setup.</p> : null}
    </SettingsCard>
  );
}

function SettingsCard(props: {
  readonly title: string;
  readonly action: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{props.title}</CardTitle>
          {props.action}
        </div>
      </CardHeader>
      <CardContent>{props.children}</CardContent>
    </Card>
  );
}

function BuildHistoryRow(props: {
  readonly build: SandboxSetupBuild;
  readonly now: number;
  readonly history: SandboxSetupSettings["history"];
  readonly inUse: boolean;
  readonly payerName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly useBuild: () => void;
}) {
  const { build, history } = props;
  const approval = history.find((row) => row.versionId === build.versionId);
  const previousApproval = history.find(
    (row) => row.approvalNumber === build.approvalNumber - 1,
  );
  const additions =
    approval?.repositories.filter(
      (repo) =>
        !(
          previousApproval?.repositories.some(
            (previous) => repositoryKey(previous) === repositoryKey(repo),
          ) ?? false
        ),
    ) ?? [];
  const endedAt = build.endedAt ?? build.startedAt;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2 py-2">
      <div className="me-auto min-w-0">
        <div className="wrap-anywhere">
          {additions.length > 0
            ? `Added ${repositoryNames(additions)}`
            : repositoryNames(approval?.repositories ?? [])}
        </div>
        <span className="text-ui-xs text-muted-foreground">
          {endedAt === null
            ? null
            : `${formatRelativeTimestamp(endedAt, props.now)} · `}
          {formatCredits(build.costMillicredits)} credits
          {build.payer === null ? null : ` · ${props.payerName}`}
        </span>
      </div>
      {props.inUse ? <Badge variant="success">In use</Badge> : null}
      {props.canEdit && build.state === "built" && !props.inUse ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.pending}
          onClick={props.useBuild}
        >
          Use this
        </Button>
      ) : null}
    </li>
  );
}

function SettingsReview(props: {
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly entry: SettingsReviewEntry;
  readonly onClose: () => void;
}) {
  const environmentId = props.target.environmentId;
  const query = useSandboxSetupVersion(environmentId, props.entry.versionId);
  const version = query.data?.version;
  const base = useSandboxSetupVersion(
    environmentId,
    version?.baseVersionId ?? null,
  );
  const action = useSandboxSetupVersionAction(null, environmentId);
  const repository = props.entry.repositories.at(0);
  const versionStillWaiting = version?.state === "sent" && version.current;
  const perform = (intent: "approve" | "discard") => {
    if (version === undefined) return;
    action.mutate(
      {
        action: intent,
        versionId: version.versionId,
        turnOnCount: props.settings.setup.turnOnCount,
        setupChat: null,
      },
      {
        onSuccess: (outcome) => {
          if (outcome.kind !== "refused") props.onClose();
        },
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Review</DialogTitle>
          <DialogDescription className="sr-only">
            Setup for {repositoryNames(props.entry.repositories)}
          </DialogDescription>
        </DialogHeader>
        {query.isError || base.isError || action.isError ? (
          <p role="alert">Could not load setup.</p>
        ) : null}
        {!versionStillWaiting || repository === undefined ? null : (
          <SandboxSetupVersionCard
            repository={repository}
            version={version}
            view="ready"
            fromReadyCard
            patch={
              version.baseVersionId === null || base.data?.version !== undefined
                ? createTwoFilesPatch(
                    "setup",
                    "setup",
                    base.data?.version.content.script ?? "",
                    version.content.script,
                    "",
                    "",
                    { context: 0 },
                  )
                : undefined
            }
            pending={action.isPending}
            onSave={() => perform("approve")}
            onDiscard={() => perform("discard")}
            onUpdate={undefined}
            onOpen={undefined}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

const repositoryStatusVariants = {
  Waiting: "warning",
  "Build failed": "destructive",
  "Set up": "success",
} as const;

function SandboxSetupRepositories(props: {
  readonly running: readonly SandboxSetupRepository[];
  readonly waiting: readonly SandboxSetupRepository[];
  readonly failed: readonly SandboxSetupRepository[];
}) {
  const rows = new Map<string, "Waiting" | "Build failed" | "Set up">();
  for (const repository of props.waiting)
    rows.set(repositoryKey(repository), "Waiting");
  for (const repository of props.failed)
    rows.set(repositoryKey(repository), "Build failed");
  for (const repository of props.running)
    rows.set(repositoryKey(repository), "Set up");
  if (rows.size === 0) return null;
  return (
    <SettingsCard title="Repositories" action={null}>
      <ul className="divide-y">
        {[...rows.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([repo, state]) => (
            <li
              key={repo}
              className="flex flex-wrap items-center justify-between gap-2 py-2"
            >
              <span className="wrap-anywhere">{repo}</span>
              <Badge variant={repositoryStatusVariants[state]}>{state}</Badge>
            </li>
          ))}
      </ul>
    </SettingsCard>
  );
}

function repositoryKey(repository: SandboxSetupRepository): string {
  return `${repository.owner}/${repository.repo}`;
}

function repositoryNames(
  repositories: readonly SandboxSetupRepository[],
): string {
  return repositories.map(repositoryKey).join(", ");
}
