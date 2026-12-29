import type { ReactNode } from "react";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { CloudPageFrame } from "@/components/settings/personal/personal-page-frame";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useKnownTeamViewer } from "@/hooks/environment/use-known-team-viewer";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { AddSkillButton } from "./add-skill-button";
import { environmentPickFor, environmentShownBy } from "./open-skills-page";
import { SkillsPage } from "./skills-page";
import { SkillsPageShell } from "./skills-page-shell";

/**
 * Settings ▸ Environment ▸ Skills: the skills of the environment picked in the
 * sidebar. A Local computer is in no environment, and a person's own skills
 * belong to the person, so it shows Personal's.
 */
export function SkillsSettingsPage(): ReactNode {
  const sidebarPick = useEnvironmentPick();
  switch (sidebarPick.kind) {
    case "team":
      return <TeamSkillsSettingsPage sidebarPick={sidebarPick} />;
    case "personal":
    case "local":
      return <PersonalSkillsSettingsPage />;
    case "unresolved":
      return null;
  }
}

function TeamSkillsSettingsPage(props: {
  readonly sidebarPick: Extract<EnvironmentPick, { readonly kind: "team" }>;
}): ReactNode {
  const envList = useEnvironmentListQuery(true);
  const shown = environmentShownBy(
    props.sidebarPick,
    null,
    envList.data?.environments,
  );
  if (shown !== null) return <EnvironmentSkillsPage environment={shown} />;
  return (
    <SkillsPageShell
      environment={null}
      actions={<AddSkillButton onAdd={null} />}
    >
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
  const personal = usePersonalEnvironment(true);
  const shown = environmentShownBy(
    { kind: "personal" },
    personal.environmentId,
    undefined,
  );
  if (shown !== null) return <EnvironmentSkillsPage environment={shown} />;
  return <PersonalSkillsPendingOrFailed personal={personal} />;
}

function PersonalSkillsPendingOrFailed(props: {
  readonly personal: {
    readonly resolved: boolean;
    readonly retry: () => void;
  };
}): ReactNode {
  return (
    <SkillsPageShell environment={null} actions={undefined}>
      {props.personal.resolved ? (
        <TeamReadFailed
          message="Couldn't read Personal's skills."
          onRetry={props.personal.retry}
        />
      ) : (
        <SettingsPageLoading testId="skills-page-loading" />
      )}
    </SkillsPageShell>
  );
}

/** The cloud Skill Store page of an environment, made afresh for another environment and another account. */
function EnvironmentSkillsPage(props: {
  readonly environment: SkillsPickEnvironment;
}): ReactNode {
  const { environment } = props;
  const { environmentId } = environment;
  const userId = useAuthStore(signedInUserId);
  const environments = useEnvironmentListQuery(true).data?.environments;
  const descriptor = environments?.find((entry) =>
    environment.personal
      ? entry.ownerKind === "user"
      : entry.environmentId === environmentId &&
        entry.ownerKind === "organization",
  );
  const viewsOnly = useKnownTeamViewer(
    environment.personal ? null : environmentId,
  );
  return (
    <CloudPageFrame
      key={`${userId ?? ""}:${environmentId}`}
      section="skills"
      pick={environmentPickFor(environment)}
      target={
        environment.personal
          ? { kind: "personal" }
          : { kind: "team", environmentId }
      }
    >
      <SkillsPage
        environment={environment}
        canAdd={descriptor?.environmentId === environmentId}
        viewsOnly={viewsOnly}
      />
    </CloudPageFrame>
  );
}
