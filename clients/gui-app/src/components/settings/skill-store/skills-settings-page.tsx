import { useEffect, useState, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { SkillsLocalSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { CloudPageFrame } from "@/components/settings/personal/personal-page-frame";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import {
  environmentPick,
  type SkillsPick,
  type SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { AddSkillButton } from "./add-skill-button";
import { AddSkillDialog } from "./add-skill-dialog";
import { InfoTip } from "./info-tip";
import {
  chooseSkillsPick,
  environmentPickFor,
  environmentShownBy,
} from "./open-skills-page";
import { SkillsForPick } from "./skills-for-pick";
import { SkillsPageMenu } from "./skills-page-menu";
import { SkillsPicker } from "./skills-picker";

function pickWithinActiveEnvironment(
  stored: SkillsPick | null,
  active: SkillsPickEnvironment,
): SkillsPick {
  if (
    stored !== null &&
    stored.environment.environmentId === active.environmentId
  ) {
    return stored;
  }
  return environmentPick(active);
}

/**
 * Settings ▸ Environment ▸ Skills: scoped strictly to the sidebar's active
 * environment.
 *
 * - On Personal or a Team: shows that environment's cloud Skill Store (and lets
 *   `SkillsPicker` narrow to a task or bot inside that same environment without
 *   jumping across environments).
 * - On a Local computer: shows that computer's own provider-folder skills
 *   (`SkillsLocalSettingsPanel`, badged `Local`), never Personal's cloud store.
 */
export function SkillsSettingsPage(): ReactNode {
  const sidebarPick = useEnvironmentPick();
  if (sidebarPick.kind === "local") {
    return <SkillsLocalSettingsPanel />;
  }
  if (sidebarPick.kind === "team") {
    return <TeamSkillsSettingsPage sidebarPick={sidebarPick} />;
  }
  if (sidebarPick.kind === "personal") {
    return <PersonalSkillsSettingsPage />;
  }
  return null;
}

function TeamSkillsSettingsPage(props: {
  readonly sidebarPick: Extract<EnvironmentPick, { readonly kind: "team" }>;
}): ReactNode {
  const stored = useSkillsPickStore((state) => state.pick);
  const userId = useAuthStore(signedInUserId);
  const envList = useEnvironmentListQuery(true);
  const shown = environmentShownBy(
    props.sidebarPick,
    null,
    envList.data?.environments,
  );
  if (shown !== null) {
    return (
      <PickedSkillsPage
        key={`${userId ?? ""}:${shown.environmentId}`}
        pick={pickWithinActiveEnvironment(stored, shown)}
        syncToStore
      />
    );
  }
  return (
    <SkillsPageShell actions={undefined}>
      <CloudPageFrame
        key={props.sidebarPick.environmentId}
        section="skills"
        pick={props.sidebarPick}
        target={{
          kind: "team",
          environmentId: props.sidebarPick.environmentId,
        }}
      >
        <div />
      </CloudPageFrame>
    </SkillsPageShell>
  );
}

function PersonalSkillsSettingsPage(): ReactNode {
  const stored = useSkillsPickStore((state) => state.pick);
  const userId = useAuthStore(signedInUserId);
  const personal = usePersonalEnvironment(true);
  const shown = environmentShownBy(
    { kind: "personal" },
    personal.environmentId,
    undefined,
  );
  if (shown !== null) {
    return (
      <PickedSkillsPage
        key={`${userId ?? ""}:${shown.environmentId}`}
        pick={pickWithinActiveEnvironment(stored, shown)}
        syncToStore
      />
    );
  }
  return <PersonalSkillsPendingOrFailed personal={personal} />;
}

function PersonalSkillsPendingOrFailed(props: {
  readonly personal: {
    readonly resolved: boolean;
    readonly retry: () => void;
  };
}): ReactNode {
  return (
    <SkillsPageShell actions={undefined}>
      {props.personal.resolved ? (
        <TeamReadFailed
          message="Couldn't read Personal's skills."
          onRetry={props.personal.retry}
        />
      ) : (
        <AgentSpinningDots
          className={undefined}
          testId="skills-page-loading"
          variant={undefined}
          tone="muted"
        />
      )}
    </SkillsPageShell>
  );
}

/**
 * The cloud Skill Store page for an environment (or a task/bot within it).
 */
function PickedSkillsPage(props: {
  readonly pick: SkillsPick;
  readonly syncToStore: boolean;
}): ReactNode {
  const { environment } = props.pick;
  const { environmentId } = environment;
  const environments = useEnvironmentListQuery(true).data?.environments;

  useEffect(() => {
    if (!props.syncToStore) return;
    const current = useSkillsPickStore.getState().pick;
    if (
      current === null ||
      current.environment.environmentId !== environmentId
    ) {
      useSkillsPickStore.getState().setPick(props.pick);
    }
  }, [environmentId, props.pick, props.syncToStore]);

  const descriptor = environments?.find((entry) =>
    environment.personal
      ? entry.ownerKind === "user"
      : entry.environmentId === environmentId &&
        entry.ownerKind === "organization",
  );
  const canAdd = descriptor?.environmentId === environmentId;
  const [addingIn, setAddingIn] = useState<string | null>(null);
  const adding = canAdd && addingIn === environmentId;
  if (addingIn !== null && !adding) setAddingIn(null);
  return (
    <SkillsPageShell
      actions={
        <div className="flex items-center gap-2">
          <SkillsPageMenu />
          <AddSkillButton
            onAdd={canAdd ? () => setAddingIn(environmentId) : null}
          />
        </div>
      }
    >
      <SkillsPicker pick={props.pick} onPick={chooseSkillsPick} />
      <CloudPageFrame
        key={environmentId}
        section="skills"
        pick={environmentPickFor(environment)}
        target={
          environment.personal
            ? { kind: "personal" }
            : { kind: "team", environmentId }
        }
      >
        <SkillsForPick pick={props.pick} onPick={chooseSkillsPick} />
        {adding ? (
          <AddSkillDialog pick={props.pick} onClose={() => setAddingIn(null)} />
        ) : null}
      </CloudPageFrame>
    </SkillsPageShell>
  );
}

function SkillsPageShell(props: {
  readonly actions: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <SettingsPanelShell
      title="Skills"
      titleInfo={
        <InfoTip
          label="Instructions agents follow for a kind of task."
          mark="info"
          side="bottom"
        />
      }
      headerAction={props.actions}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className="flex flex-col gap-4">{props.children}</div>
    </SettingsPanelShell>
  );
}
