import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  sandboxSetupVersionBuild,
  type SandboxSetupApproval,
  type SandboxSetupBuild,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ChevronDown } from "lucide-react";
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
  shownSandboxSetupAnswer,
  useSandboxSetupData,
  useSandboxSetupIdentity,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupRepository,
  type SandboxSetupSettings,
  type SandboxSetupOs,
  type SandboxSetupTarget,
} from "./sandbox-setup-account";
import { SandboxSetupError, SetupCode } from "./sandbox-setup-cards";
import {
  FixSandboxSetup,
  SandboxSetupBuildControls,
} from "./sandbox-setup-build-controls";
import { SandboxSetupProposalCard } from "./sandbox-setup-proposal-card";
import { SandboxSetupScriptEditor } from "./sandbox-setup-script-editor";
import {
  SandboxSetupVersionBadge,
  SandboxSetupWorking,
} from "./sandbox-setup-version-card";

type OpenSetupDraft = () => void;
type UseSetupBuildInput = {
  readonly buildId: string;
  readonly turnOnCount: number;
};

interface SetupSettingsProps {
  readonly environmentId: string;
  readonly payerName: string;
  readonly onNewTask: Readonly<Record<SandboxSetupOs, OpenSetupDraft | null>>;
  readonly beforeFixOpen?: () => void;
}

type SettingsReviewEntry = SandboxSetupSettings["waiting"][number];

interface PlatformSetupSettings {
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly builds: readonly SandboxSetupBuild[];
  readonly runningBuild: SandboxSetupBuild | undefined;
}

export function SandboxSetupSettingsSection(props: SetupSettingsProps) {
  const { environmentId } = props;
  const linux = useSandboxSetupData({ environmentId, os: "linux" });
  const windows = useSandboxSetupData({ environmentId, os: "windows" });
  // A failed check keeps the last answer on screen: the section, an open
  // script editor and an open review stay as they were, with the error beside.
  const platforms = [linux, windows].flatMap(
    (data): PlatformSetupSettings[] => {
      const answer = shownSandboxSetupAnswer(data);
      if (answer === null) return [];
      const builds = answer.builds.filter(
        (build) => build.os === answer.target.os,
      );
      return [
        {
          target: answer.target,
          settings: answer.settings,
          builds,
          runningBuild: findRunningBuild(answer.settings, builds),
        },
      ];
    },
  );
  const failed = linux.kind === "error" || windows.kind === "error";
  if (platforms.length === 0)
    return failed ? <SandboxSetupError operation="load" /> : null;
  return <SetupSettingsBody {...props} platforms={platforms} failed={failed} />;
}

function SetupSettingsBody(
  props: SetupSettingsProps & {
    readonly platforms: readonly PlatformSetupSettings[];
    readonly failed: boolean;
  },
) {
  const { platforms, environmentId } = props;
  const [review, setReview] = useState<
    (SetupSelection & { readonly entry: SettingsReviewEntry }) | null
  >(null);
  const { rebuild, useBuild } = useSandboxSetupBuildActions(environmentId);
  const now = useNowMs(30_000, true);
  const reviewedPlatform = editableSetup(platforms, review);
  if (review !== null && reviewedPlatform === undefined) setReview(null);
  return (
    <section className="grid min-w-0 gap-3">
      <h2 className="font-semibold">Setup</h2>
      {props.failed ? <SandboxSetupError operation="load" /> : null}
      {platforms.map(({ target, settings, runningBuild }) => {
        const { os } = target;
        const { turnOnCount } = settings.setup;
        const rebuilding = rebuild.isPending && rebuild.variables.os === os;
        return (
          <SetupSettingsHeader
            key={os}
            os={os}
            runningBuild={runningBuild}
            now={now}
            approvalNumber={
              settings.canEdit ? settings.approved?.approvalNumber : undefined
            }
            onRebuild={(approvalNumber) =>
              rebuild.mutate({ os, approvalNumber, turnOnCount })
            }
            rebuildPending={rebuild.isPending}
            rebuilding={rebuilding}
            onNewTask={props.onNewTask[os]}
          />
        );
      })}
      <SettingsWaiting platforms={platforms} onReview={setReview} />
      <div className="grid min-w-0 items-start gap-3 md:grid-cols-2">
        <SettingsScripts platforms={platforms} />
        <SettingsBuildHistory
          environmentId={environmentId}
          beforeFixOpen={props.beforeFixOpen ?? null}
          platforms={platforms}
          payerName={props.payerName}
          now={now}
          onUseBuild={useBuild.mutate}
          useBuildPending={useBuild.isPending}
          usingBuildId={
            useBuild.isPending ? useBuild.variables.buildId : undefined
          }
        />
      </div>
      <SandboxSetupRepositories
        environmentId={environmentId}
        beforeFixOpen={props.beforeFixOpen ?? null}
        running={platforms.flatMap(
          ({ settings }) => settings.running?.repositories ?? [],
        )}
        waiting={platforms.flatMap(
          ({ settings }) =>
            settings.waitingRepositories ??
            settings.waiting.flatMap((entry) => entry.repositories),
        )}
        failed={platforms.flatMap(failedSetupRepositories)}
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
  const [editing, setEditing] = useState<{
    readonly target: SandboxSetupTarget;
    readonly versionId: string;
    readonly turnOnCount: number;
    readonly script: string;
  } | null>(null);
  const scripts = props.platforms.flatMap(({ settings, target }) => {
    const { approved, canEdit, setup } = settings;
    return approved === null || approved.script === null
      ? []
      : [
          {
            target,
            script: approved.script,
            versionId: approved.versionId,
            turnOnCount: setup.turnOnCount,
            canEdit,
          },
        ];
  });
  // The editor also needs its script: with none, the card below is not drawn.
  const stillEditable =
    editing !== null &&
    editableSetup(props.platforms, {
      os: editing.target.os,
      turnOnCount: editing.turnOnCount,
    }) !== undefined &&
    scripts.some((entry) => entry.target.os === editing.target.os);
  if (editing !== null && !stillEditable) setEditing(null);
  if (scripts.length === 0) return null;
  const singleScript = scripts.length === 1 ? scripts[0] : undefined;
  return (
    <>
      <Collapsible asChild>
        <Card size="sm">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="ghost" size="sm">
                    Script
                    <ChevronDown
                      aria-hidden
                      className="group-aria-expanded/button:rotate-180"
                    />
                  </Button>
                </CollapsibleTrigger>
              </CardTitle>
              {singleScript?.canEdit ? (
                <EditScriptButton onEdit={() => setEditing(singleScript)} />
              ) : null}
            </div>
          </CardHeader>
          <CollapsibleContent asChild>
            <CardContent>
              {scripts.map((entry) => (
                <div key={entry.target.os} className="grid gap-2">
                  {singleScript === undefined ? (
                    <div className="flex items-center justify-between gap-2">
                      <span>{platformName(entry.target.os)}</span>
                      {entry.canEdit ? (
                        <EditScriptButton onEdit={() => setEditing(entry)} />
                      ) : null}
                    </div>
                  ) : null}
                  <SetupCode>{entry.script}</SetupCode>
                </div>
              ))}
            </CardContent>
          </CollapsibleContent>
        </Card>
      </Collapsible>
      {editing === null || !stillEditable ? null : (
        <SandboxSetupScriptEditor
          {...editing}
          onClose={() => setEditing(null)}
        />
      )}
    </>
  );
}

interface SetupSelection {
  readonly os: SandboxSetupOs;
  readonly turnOnCount: number;
}

/**
 * A selection opened in Settings (the script editor, Review) belongs to the
 * setup it opened on, and holds only while the held answer still lets the
 * viewer edit that setup. An answer of off, of no edit or of a new turn-on
 * ends it for good, so a later editable answer does not open it again unasked.
 * A failed check keeps the last answer in `platforms`, so it stays through it.
 */
function editableSetup(
  platforms: readonly PlatformSetupSettings[],
  selection: SetupSelection | null,
): PlatformSetupSettings | undefined {
  if (selection === null) return undefined;
  return platforms.find(
    ({ target, settings }) =>
      target.os === selection.os &&
      settings.canEdit &&
      settings.setup.turnOnCount === selection.turnOnCount,
  );
}

function EditScriptButton(props: { readonly onEdit: () => void }) {
  return (
    <Button type="button" size="sm" variant="outline" onClick={props.onEdit}>
      Edit
    </Button>
  );
}

function SettingsBuildHistory(props: {
  readonly environmentId: string;
  readonly beforeFixOpen: (() => void) | null;
  readonly platforms: readonly PlatformSetupSettings[];
  readonly now: number;
  readonly payerName: string;
  readonly onUseBuild: (input: UseSetupBuildInput) => void;
  readonly useBuildPending: boolean;
  readonly usingBuildId: string | undefined;
}) {
  const entries = props.platforms
    .flatMap(({ target, settings, builds, runningBuild }) => {
      const runningBuildId = runningBuild?.buildId;
      const approvedBuildId =
        settings.approved === null
          ? undefined
          : sandboxSetupVersionBuild(builds, {
              versionId: settings.approved.versionId,
              os: target.os,
            })?.buildId;
      return builds.map((build) => ({
        build,
        runningBuildId,
        approvedBuildId,
        settings,
      }));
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
        {entries.map(({ build, runningBuildId, approvedBuildId, settings }) => (
          <BuildHistoryRow
            key={build.buildId}
            build={build}
            now={props.now}
            history={settings.history}
            inUse={build.buildId === runningBuildId}
            payerName={props.payerName}
            canEdit={settings.canEdit}
            showPlatform={props.platforms.length > 1}
            useBuild={() =>
              props.onUseBuild({
                buildId: build.buildId,
                turnOnCount: settings.setup.turnOnCount,
              })
            }
            pending={props.useBuildPending}
            working={props.usingBuildId === build.buildId}
            controls={
              <>
                {build.failureKind === "replaced" ? (
                  <SandboxSetupVersionBadge pill="replaced" />
                ) : null}
                <SandboxSetupBuildControls
                  environmentId={props.environmentId}
                  build={build}
                  canFix={
                    build.failureKind === "script" &&
                    build.buildId === approvedBuildId
                  }
                  beforeFixOpen={props.beforeFixOpen}
                />
              </>
            }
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
  readonly rebuilding: boolean;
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
            aria-busy={props.rebuilding}
            onClick={() => props.onRebuild(approvalNumber)}
          >
            Rebuild
            {props.rebuilding ? <SandboxSetupWorking /> : null}
          </Button>
        )}
        {onNewTask === null ? null : (
          <Button type="button" size="sm" onClick={onNewTask}>
            Set up with an agent
          </Button>
        )}
      </div>
    </div>
  );
}

function findRunningBuild(
  settings: SandboxSetupSettings,
  builds: readonly SandboxSetupBuild[],
): SandboxSetupBuild | undefined {
  const running = settings.running;
  if (running === null) return undefined;
  let previous: SandboxSetupBuild | undefined;
  for (const build of builds) {
    if (build.state !== "built" || build.buildNumber === null) continue;
    if (
      build.buildNumber === running.buildNumber &&
      build.versionId === running.versionId &&
      build.approvalNumber === running.approvalNumber
    )
      return build;
    if (
      build.buildNumber < running.buildNumber &&
      build.buildNumber > (previous?.buildNumber ?? 0)
    )
      previous = build;
  }
  // The account can advance before the list shows that build as built.
  return previous;
}

function failedSetupRepositories({
  target,
  settings,
  builds,
}: PlatformSetupSettings) {
  const approved = settings.approved;
  if (approved === null || approved.versionId === settings.running?.versionId)
    return [];
  const build = sandboxSetupVersionBuild(builds, {
    versionId: approved.versionId,
    os: target.os,
  });
  if (build?.state !== "failed" || build.failureKind === "replaced") return [];
  return approved.repositories.map((repository) => ({ repository, build }));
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
      // What is shown is the reads' to decide: a write's answer, a missing
      // route included, is only a failed save.
      if (result.kind !== "ok") throw new Error("Could not rebuild setup.");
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
      if (result.kind !== "ok") throw new Error("Could not use this setup.");
    },
    onSuccess: invalidate,
  });
  return { rebuild, useBuild };
}

function SettingsWaiting(props: {
  readonly platforms: readonly PlatformSetupSettings[];
  readonly onReview: (
    review: SetupSelection & { readonly entry: SettingsReviewEntry },
  ) => void;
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
            onReview={() =>
              props.onReview({ entry, os: target.os, turnOnCount })
            }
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
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const action = useSandboxSetupVersionAction(
    environmentId,
    entry.versionId,
    turnOnCount,
  );
  const refusal = action.data?.kind === "refused" ? action.data.code : null;
  const locked = action.isPending || action.data !== undefined;
  const authorName = entry.author?.displayName ?? null;
  return (
    <li className="flex flex-wrap items-center gap-2 py-2">
      <span className="me-auto">
        Add {repositoryNames(entry.repositories)}
        {authorName === null ? null : ` · proposed by ${authorName}`}
      </span>
      {refusal === null ? null : (
        <SandboxSetupVersionBadge
          pill={refusal === "setup_waiting" ? "waiting" : "changed"}
        />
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
        aria-busy={action.pendingAction === "discard"}
        onClick={() => setConfirmDiscard(true)}
      >
        Discard…
        {action.pendingAction === "discard" ? <SandboxSetupWorking /> : null}
      </Button>
      <ConfirmDestructiveDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title={`Discard the proposed setup for ${repositoryNames(entry.repositories)}?`}
        description={
          authorName === null
            ? "Discard this proposal?"
            : `Proposed by ${authorName}.`
        }
        cascadeSummary={null}
        actionLabel="Discard proposal"
        isPending={false}
        blockedReason={null}
        onConfirm={() => {
          setConfirmDiscard(false);
          action.mutate({
            action: "discard",
            versionId: entry.versionId,
            turnOnCount,
            expectedState: "sent",
          });
        }}
      />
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
  readonly working: boolean;
  readonly showPlatform: boolean;
  readonly useBuild: () => void;
  readonly controls: ReactNode;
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
            (previous) =>
              sandboxSetupRepositoryKey(previous) ===
              sandboxSetupRepositoryKey(repo),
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
      {props.controls}
      {props.canEdit && build.state === "built" && !props.inUse ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.pending}
          aria-busy={props.working}
          onClick={props.useBuild}
        >
          Use this
          {props.working ? <SandboxSetupWorking /> : null}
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
  const { environmentId } = props.target;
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
        <SandboxSetupProposalCard
          environmentId={environmentId}
          versionId={props.entry.versionId}
          repositories={props.entry.repositories}
          source={{
            kind: "review",
            settings: props.settings,
            onDecided: props.onClose,
          }}
        />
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
  readonly environmentId: string;
  readonly beforeFixOpen: (() => void) | null;
  readonly running: readonly SandboxSetupRepository[];
  readonly waiting: readonly SandboxSetupRepository[];
  readonly failed: readonly {
    readonly repository: SandboxSetupRepository;
    readonly build: SandboxSetupBuild;
  }[];
}) {
  const rows = new Map<
    string,
    {
      readonly name: string;
      readonly state: keyof typeof repositoryStatusVariants;
      readonly fixBuild: SandboxSetupBuild | null;
    }
  >();
  const place = (
    repository: SandboxSetupRepository,
    state: keyof typeof repositoryStatusVariants,
    fixBuild: SandboxSetupBuild | null,
  ) => {
    const key = sandboxSetupRepositoryKey(repository);
    rows.set(key, {
      name: repositoryName(repository),
      state,
      fixBuild: rows.get(key)?.fixBuild ?? fixBuild,
    });
  };
  for (const repository of props.waiting) place(repository, "Waiting", null);
  for (const repository of props.running) place(repository, "Set up", null);
  for (const { repository, build } of props.failed) {
    place(
      repository,
      "Build failed",
      build.failureKind === "script" ? build : null,
    );
  }
  if (rows.size === 0) return null;
  return (
    <SettingsCard title="Repositories" action={null}>
      <ul className="divide-y">
        {[...rows.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, { name, state, fixBuild }]) => {
            const badge = (
              <Badge variant={repositoryStatusVariants[state]}>{state}</Badge>
            );
            return (
              <li
                key={key}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <span className="wrap-anywhere">{name}</span>
                {fixBuild === null ? (
                  badge
                ) : (
                  <div className="ms-auto flex flex-wrap items-center justify-end gap-2">
                    {badge}
                    <FixSandboxSetup
                      key={fixBuild.buildId}
                      environmentId={props.environmentId}
                      build={fixBuild}
                      beforeFixOpen={props.beforeFixOpen}
                    />
                  </div>
                )}
              </li>
            );
          })}
      </ul>
    </SettingsCard>
  );
}

function repositoryName(repository: SandboxSetupRepository): string {
  return `${repository.owner}/${repository.repo}`;
}

function repositoryNames(
  repositories: readonly SandboxSetupRepository[],
): string {
  return repositories.map(repositoryName).join(", ");
}
