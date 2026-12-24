import type { ReactNode } from "react";
import { configurationRoleOf } from "@/components/settings/environment/configuration-source";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { SkillsLocalSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { CloudPageFrame } from "@/components/settings/personal/personal-page-frame";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { AddSkillButton } from "./add-skill-button";
import { environmentPickFor, environmentShownBy } from "./open-skills-page";
import { SkillsPage } from "./skills-page";
import { SkillsPageShell } from "./skills-page-shell";

/**
 * Settings ▸ Environment ▸ Skills: scoped strictly to the sidebar's active
 * environment.
 *
 * - On Personal or a Team: shows that environment's cloud Skill Store.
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
  const envList = useEnvironmentListQuery(true);
  const shown = environmentShownBy(
    props.sidebarPick,
    null,
    envList.data?.environments,
  );
  if (shown !== null) return <EnvironmentSkillsPage environment={shown} />;
  return (
    <SkillsPageShell actions={<AddSkillButton onAdd={null} />}>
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
    <SkillsPageShell actions={undefined}>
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
  const environments = useEnvironmentListQuery(true);
  const descriptor = environments.data?.environments.find((entry) =>
    environment.personal
      ? entry.ownerKind === "user"
      : entry.environmentId === environmentId &&
        entry.ownerKind === "organization",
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
        // Not `useCanEditConfiguration`, which is also false in a person's own
        // Personal while the app's window runs on a team's computer.
        // A team the list could not place reads as a viewer's too, without a
        // handle: nobody is locked for that.
        viewsOnly={
          descriptor !== undefined &&
          !environments.isError &&
          descriptor.providerHandle !== null &&
          configurationRoleOf(descriptor) === "viewer"
        }
      />
    </CloudPageFrame>
  );
}
