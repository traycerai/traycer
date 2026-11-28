import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type {
  SandboxSetupApproval,
  SandboxSetupBuild,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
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
  SandboxSetupOs,
  SandboxSetupTarget,
} from "./sandbox-setup-account";
import { SandboxSetupError, SetupCode } from "./sandbox-setup-cards";
import { SandboxSetupVersionCard } from "./sandbox-setup-version-card";
import { setupReviewPatch } from "./sandbox-setup-script-patch";
import { SandboxSetupSettingsStart } from "./sandbox-setup-settings-start";

type OpenSetupDraft = (agent: ChatRunSettings) => void;
type UseSetupBuildInput = {
  readonly buildId: string;
  readonly turnOnCount: number;
};

interface SetupSettingsProps {
  readonly environmentId: string;
  readonly payerName: string;
  readonly onNewTask: Readonly<Record<SandboxSetupOs, OpenSetupDraft | null>>;
}

type SettingsReviewEntry = SandboxSetupSettings["waiting"][number];

interface PlatformSetupSettings {
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
}

export function SandboxSetupSettingsSection(props: SetupSettingsProps) {
  const { environmentId } = props;
  const linux = useSandboxSetupData({ environmentId, os: "linux" });
  const windows = useSandboxSetupData({ environmentId, os: "windows" });
  const platforms = [linux, windows].flatMap((data): PlatformSetupSettings[] =>
    data.kind === "active"
      ? [
          {
            target: data.target,
            settings: data.settings,
            builds: data.builds.filter((build) => build.os === data.target.os),
          },
        ]
      : [],
  );
  const failed = linux.kind === "error" || windows.kind === "error";
  return (
    <>
      {failed ? <SandboxSetupError operation="load" /> : null}
      {platforms.length > 0 ? (
        <SetupSettingsBody {...props} platforms={platforms} />
      ) : null}
    </>
  );
}

function SetupSettingsBody(
  props: SetupSettingsProps & {
    readonly platforms: readonly PlatformSetupSettings[];
  },
) {
  const { platforms, environmentId } = props;
  const [review, setReview] = useState<{
    entry: SettingsReviewEntry;
    os: SandboxSetupOs;
  } | null>(null);
  const { rebuild, useBuild } = useSandboxSetupBuildActions(environmentId);
  const now = useNowMs(30_000);
  const reviewedPlatform = platforms.find(
    ({ target }) => target.os === review?.os,
  );
  return (
    <section className="grid min-w-0 gap-3">
      <h2 className="font-semibold">Setup</h2>
      {platforms.map(({ target, settings, builds }) => {
        const { os } = target;
        const { turnOnCount } = settings.setup;
        return (
          <SetupSettingsHeader
            key={os}
            os={os}
            runningBuild={findRunningBuild(settings, builds)}
            now={now}
            approvalNumber={
              settings.canEdit && rebuild.data !== "route-missing"
                ? settings.approved?.approvalNumber
                : undefined
            }
            onRebuild={(approvalNumber) =>
              rebuild.mutate({ os, approvalNumber, turnOnCount })
            }
            rebuildPending={rebuild.isPending}
            onNewTask={props.onNewTask[os]}
          />
        );
      })}
      <SettingsWaiting
        platforms={platforms}
        onReview={(entry, os) => setReview({ entry, os })}
      />
      <div className="grid min-w-0 items-start gap-3 md:grid-cols-2">
        <SettingsScripts platforms={platforms} />
        <SettingsBuildHistory
          platforms={platforms}
          payerName={props.payerName}
          now={now}
          onUseBuild={useBuild.mutate}
          useBuildPending={useBuild.isPending}
          useBuildAvailable={useBuild.data !== "route-missing"}
        />
      </div>
      <SandboxSetupRepositories
        running={platforms.flatMap(
          ({ settings }) => settings.running?.repositories ?? [],
        )}
        waiting={platforms.flatMap(
          ({ settings }) =>
            settings.waitingRepositories ??
            settings.waiting.flatMap((entry) => entry.repositories),
        )}
        failed={platforms.flatMap(({ settings, builds }) =>
          failedSetupRepositories(settings, builds),
        )}
      />
      {review === null || reviewedPlatform === undefined ? null : (
        <SettingsReview
          target={reviewedPlatform.target}
          settings={reviewedPlatform.settings}
          entry={review.entry}
          onClose={() => setReview(null)}
        />
      )}
      {rebuild.isError || useBuild.isError ? (
        <SandboxSetupError operation="save" />
      ) : null}
    </section>
  );
}

function SettingsScripts(props: {
  readonly platforms: readonly PlatformSetupSettings[];
}) {
  const scripts = props.platforms.flatMap(({ settings, target }) => {
    const script = settings.approved?.script;
    return script === undefined || script === null
      ? []
      : [{ os: target.os, script }];
  });
  if (scripts.length === 0) return null;
  return (
    <SettingsCard title="Script" action={null}>
      {scripts.map(({ os, script }) => (
        <div key={os} className="grid gap-2">
          {scripts.length > 1 ? <span>{platformName(os)}</span> : null}
          <SetupCode>{script}</SetupCode>
        </div>
      ))}
    </SettingsCard>
  );
}

function SettingsBuildHistory(props: {
  readonly platforms: readonly PlatformSetupSettings[];
  readonly now: number;
  readonly payerName: string;
  readonly onUseBuild: (input: UseSetupBuildInput) => void;
  readonly useBuildPending: boolean;
  readonly useBuildAvailable: boolean;
}) {
  const entries = props.platforms
    .flatMap(({ settings, builds }) => {
      const runningBuildId = findRunningBuild(settings, builds)?.buildId;
      return builds.map((build) => ({ build, runningBuildId, settings }));
    })
    .sort(
      (a, b) =>
        (b.build.endedAt ?? b.build.startedAt ?? 0) -
        (a.build.endedAt ?? a.build.startedAt ?? 0),
    );
  if (entries.length === 0) return null;
  return (
    <SettingsCard title="History" action={null}>
      <ul className="divide-y">
        {entries.map(({ build, runningBuildId, settings }) => (
          <BuildHistoryRow
            key={build.buildId}
            build={build}
            now={props.now}
            history={settings.history}
            inUse={build.buildId === runningBuildId}
            payerName={props.payerName}
            canEdit={settings.canEdit}
            showPlatform={props.platforms.length > 1}
            useBuild={
              props.useBuildAvailable
                ? () =>
                    props.onUseBuild({
                      buildId: build.buildId,
                      turnOnCount: settings.setup.turnOnCount,
                    })
                : null
            }
            pending={props.useBuildPending}
          />
        ))}
      </ul>
    </SettingsCard>
  );
}

function platformName(os: SandboxSetupOs): string {
  return os === "linux" ? "Linux" : "Windows";
}

function SetupSettingsHeader(props: {
  readonly os: SandboxSetupTarget["os"];
  readonly runningBuild: SandboxSetupBuild | undefined;
  readonly now: number;
  readonly approvalNumber: number | undefined;
  readonly onRebuild: (approvalNumber: number) => void;
  readonly rebuildPending: boolean;
  readonly onNewTask: OpenSetupDraft | null;
}) {
  const { approvalNumber, runningBuild, onNewTask } = props;
  const imageTimestamp = runningBuild?.imageCreatedAt ?? null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {runningBuild === undefined ? null : (
        <Badge variant="success">Image ready</Badge>
      )}
      <span className="text-ui-xs text-muted-foreground">
        {platformName(props.os)}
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

function useSandboxSetupBuildActions(environmentId: string) {
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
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
    mutationFn: async (approval: SandboxSetupApproval, pressed) => {
      if (!pressed.cloud.onOriginSignIn()) return;
      const result = await pressed.auth.rebuildSandboxSetup(
        environmentId,
        approval,
      );
      if (result.kind === "route-missing") return result.kind;
      if (result.kind !== "ok") throw new Error("Could not rebuild setup.");
      return result.kind;
    },
    onSuccess: invalidate,
  });
  const useBuild = usePressCapturedMutation(capturePress, {
    mutationKey: sandboxSetupQueryKeys.action(environmentId, "use-build"),
    mutationFn: async (input: UseSetupBuildInput, pressed) => {
      if (!pressed.cloud.onOriginSignIn()) return;
      const result = await pressed.auth.selectSandboxSetupBuild(
        environmentId,
        input.buildId,
        input.turnOnCount,
      );
      if (result.kind === "route-missing") return result.kind;
      if (result.kind !== "ok") throw new Error("Could not use this setup.");
      return result.kind;
    },
    onSuccess: invalidate,
  });
  return { rebuild, useBuild };
}

function SettingsWaiting(props: {
  readonly platforms: readonly PlatformSetupSettings[];
  readonly onReview: (entry: SettingsReviewEntry, os: SandboxSetupOs) => void;
}) {
  const rows = props.platforms.flatMap(({ target, settings }) =>
    settings.canEdit
      ? settings.waiting.map((entry) => ({
          entry,
          target,
          turnOnCount: settings.setup.turnOnCount,
        }))
      : [],
  );
  if (rows.length === 0) return null;
  return (
    <SettingsCard title="Waiting for you" action={null}>
      <ul className="divide-y">
        {rows.map(({ entry, target, turnOnCount }) => (
          <SettingsWaitingRow
            key={entry.versionId}
            entry={entry}
            environmentId={target.environmentId}
            turnOnCount={turnOnCount}
            onReview={() => props.onReview(entry, target.os)}
          />
        ))}
      </ul>
    </SettingsCard>
  );
}

function SettingsWaitingRow(props: {
  readonly entry: SettingsReviewEntry;
  readonly environmentId: string;
  readonly turnOnCount: number;
  readonly onReview: () => void;
}) {
  const { entry, environmentId, turnOnCount } = props;
  const action = useSandboxSetupVersionAction(
    null,
    environmentId,
    entry.versionId,
    turnOnCount,
  );
  const refusal = action.data?.kind === "refused" ? action.data.code : null;
  const locked = action.isPending || action.data !== undefined;
  return (
    <li className="flex flex-wrap items-center gap-2 py-2">
      <span className="me-auto">
        Add {repositoryNames(entry.repositories)}
        {entry.author.displayName === null
          ? null
          : ` · proposed by ${entry.author.displayName}`}
      </span>
      {refusal === null ? null : (
        <Badge variant="warning">
          {refusal === "setup_waiting"
            ? "Waiting for an editor"
            : "The setup changed"}
        </Badge>
      )}
      <Button
        type="button"
        size="sm"
        disabled={locked}
        onClick={props.onReview}
      >
        Review
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={locked}
        onClick={() =>
          action.mutate({
            action: "discard",
            versionId: entry.versionId,
            turnOnCount,
            setupChat: null,
          })
        }
      >
        Discard
      </Button>
      {action.isError ? <SandboxSetupError operation="save" /> : null}
    </li>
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
  readonly showPlatform: boolean;
  readonly useBuild: (() => void) | null;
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
          {props.showPlatform ? `${platformName(build.os)} · ` : null}
          {endedAt === null
            ? null
            : `${formatRelativeTimestamp(endedAt, props.now)} · `}
          {formatCredits(build.costMillicredits)} credits
          {build.payer === null ? null : ` · ${props.payerName}`}
        </span>
      </div>
      {props.inUse ? <Badge variant="success">In use</Badge> : null}
      {props.canEdit &&
      build.state === "built" &&
      !props.inUse &&
      props.useBuild !== null ? (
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

type SetupVersionRefusal = "setup_waiting" | "setup_out_of_date" | null;

function SettingsReview(props: {
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly entry: SettingsReviewEntry;
  readonly onClose: () => void;
}) {
  const { environmentId } = props.target;
  const { versionId } = props.entry;
  const { turnOnCount } = props.settings.setup;
  const action = useSandboxSetupVersionAction(
    null,
    environmentId,
    versionId,
    turnOnCount,
  );
  const refusal = action.data?.kind === "refused" ? action.data.code : null;
  const perform = (intent: "approve" | "discard") => {
    action.mutate(
      { action: intent, versionId, turnOnCount, setupChat: null },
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
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Review</DialogTitle>
        </DialogHeader>
        <SettingsReviewContent
          environmentId={environmentId}
          entry={props.entry}
          refusal={refusal}
          pending={action.isPending}
          perform={perform}
        />
        {action.isError ? <SandboxSetupError operation="save" /> : null}
      </DialogContent>
    </Dialog>
  );
}

function SettingsReviewContent(props: {
  readonly environmentId: string;
  readonly entry: SettingsReviewEntry;
  readonly refusal: SetupVersionRefusal;
  readonly pending: boolean;
  readonly perform: (action: "approve" | "discard") => void;
}) {
  const query = useSandboxSetupVersion(
    props.environmentId,
    props.entry.versionId,
  );
  const version = query.data?.version;
  const base = useSandboxSetupVersion(
    props.environmentId,
    version?.baseVersionId ?? null,
  );
  if (query.isError || base.isError)
    return <SandboxSetupError operation="load" />;
  const view = settingsReviewView(props.refusal, version?.current);
  if (version === undefined || props.entry.repositories.length === 0) {
    if (view === "ready") return null;
    return (
      <Badge variant="warning">
        {view === "waiting" ? "Waiting for an editor" : "The setup changed"}
      </Badge>
    );
  }
  const canAct = view === "ready" && version.state === "sent";
  const patch = setupReviewPatch(version, base.data?.version.content.script);
  return (
    <SandboxSetupVersionCard
      repositories={props.entry.repositories}
      version={version}
      view={view}
      fromReadyCard
      patch={patch}
      pending={props.pending}
      onSave={canAct ? () => props.perform("approve") : undefined}
      onDiscard={canAct ? () => props.perform("discard") : undefined}
      onUpdate={undefined}
      onOpen={undefined}
    />
  );
}

function settingsReviewView(
  refusal: SetupVersionRefusal,
  current: boolean | undefined,
) {
  if (refusal === "setup_waiting") return "waiting";
  if (refusal === "setup_out_of_date" || current === false) return "changed";
  return "ready";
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
