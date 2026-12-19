import { useEffect, useRef, useState, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { useEnvironmentReachLine } from "@/components/settings/environment/environment-reach-line";
import { SetForOneHostButton } from "@/components/settings/environment/environment-host-controls";
import { SkillsLocalSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { CloudPageFrame } from "@/components/settings/personal/personal-page-frame";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useSkillPlacesQuery } from "@/hooks/skill-store/use-skill-places-query";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import {
  environmentPick,
  type BotPick,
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
  NewSkillsControl,
  type NewSkillsControlHandle,
} from "./new-skills-control";
import {
  chooseSkillsPick,
  environmentPickFor,
  environmentShownBy,
} from "./open-skills-page";
import { SkillsForPick } from "./skills-for-pick";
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
  if (
    stored !== null &&
    !stored.environment.personal &&
    stored.environment.environmentId === props.sidebarPick.environmentId
  ) {
    return (
      <PickedSkillsPage
        key={`${userId ?? ""}:${stored.environment.environmentId}`}
        pick={stored}
        syncToStore={false}
      />
    );
  }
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
      <PickedSkillsPageShell
        pick={props.pick}
        canAdd={canAdd}
        adding={adding}
        teamHandle={
          canAdd && !environment.personal
            ? (descriptor?.providerHandle ?? null)
            : null
        }
        onAdd={() => setAddingIn(environmentId)}
        onCloseAdd={() => setAddingIn(null)}
      />
    </CloudPageFrame>
  );
}

function PickedSkillsPageShell(props: {
  readonly pick: SkillsPick;
  readonly canAdd: boolean;
  readonly adding: boolean;
  readonly teamHandle: string | null;
  readonly onAdd: () => void;
  readonly onCloseAdd: () => void;
}): ReactNode {
  const reachLine = useEnvironmentReachLine(null);
  const newSkillsControlRef = useRef<NewSkillsControlHandle>(null);
  return (
    <SkillsPageShell
      description={reachLine}
      actions={
        <div className="flex items-center gap-2">
          {props.pick.kind === "environment" ? (
            <SetForOneHostButton
              tab="providers"
              providerId={null}
              segment="skills"
              focusKey={null}
              returnTo={{
                section: "skills",
                label: "Skills",
                providerId: null,
              }}
              scope={{
                kinds: ["skill_provider_toggle", "host_skill"],
                exactKey: null,
                keyPrefix: null,
                keys: null,
                envOs: null,
              }}
              hostFilterLabel="Skills"
              providerOff={false}
              providerDisplayName={null}
              selectedOs="any"
            />
          ) : null}
          <AddSkillButton onAdd={props.canAdd ? props.onAdd : null} />
        </div>
      }
    >
      {props.pick.kind === "bot" ? (
        // Each pick, whoever stored it, is compared with a read made after
        // it: a read older than the pick would put back the bot as it was.
        <BotPickFollowsItsRow
          key={JSON.stringify(props.pick)}
          pick={props.pick}
        />
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <SkillsPicker pick={props.pick} onPick={chooseSkillsPick} />
        {props.canAdd ? (
          <NewSkillsControl
            environment={props.pick.environment}
            controlRef={newSkillsControlRef}
          />
        ) : null}
      </div>
      <SkillsForPick
        pick={props.pick}
        onPick={chooseSkillsPick}
        onChangeNewSkills={() => newSkillsControlRef.current?.open()}
      />
      {props.adding ? (
        <AddSkillDialog
          pick={props.pick}
          teamHandle={props.teamHandle}
          onClose={props.onCloseAdd}
        />
      ) : null}
    </SkillsPageShell>
  );
}

/**
 * A picked bot is stored as its row read when it was picked, and its look,
 * name and task can change after that. Its row is read again from the first
 * page of the picker's own search among its task's bots, and a row that
 * differs becomes the pick, so the page draws the bot as the picker's row
 * does. A bot that page doesn't hold stays as it was picked.
 */
function BotPickFollowsItsRow(props: { readonly pick: BotPick }): null {
  const { pick } = props;
  const bots = useSkillPlacesQuery({
    query: "",
    kind: "bots",
    environmentId: null,
    taskId: pick.taskId,
  });
  // Rows a previous mount read are still cached when this one first renders;
  // only this mount's own read is newer than the pick.
  const row = bots.isFetchedAfterMount
    ? bots.data?.pages
        .flatMap((page) => page.rows)
        .find((place) => place.kind === "bot" && place.chatId === pick.chatId)
    : undefined;
  // A refresh, not the person's choice: only its environment, if that
  // changed, moves the sidebar.
  useEffect(() => {
    if (row !== undefined && JSON.stringify(row) !== JSON.stringify(pick))
      useSkillsPickStore.getState().setPick(row);
  }, [row, pick]);
  return null;
}

function SkillsPageShell(props: {
  readonly description?: string | null;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <SettingsPanelShell
      title="Skills"
      description={props.description ?? undefined}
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
