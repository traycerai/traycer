import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useSkillPlacesQuery } from "@/hooks/skill-store/use-skill-places-query";
import {
  environmentPickValue,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  environmentPick,
  type BotPick,
  type SkillsPick,
  type SkillsPickEnvironment,
} from "@/lib/skill-store/skills-pick";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import { useSkillsPickStore } from "@/stores/settings/skills-pick-store";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { CloudPageFrame } from "@/components/settings/personal/personal-page-frame";
import { AddSkillButton } from "./add-skill-button";
import { AddSkillDialog } from "./add-skill-dialog";
import { InfoTip } from "./info-tip";
import { NewSkillsControl } from "./new-skills-control";
import { chooseSkillsPick, environmentPickFor } from "./open-skills-page";
import { SkillsForPick } from "./skills-for-pick";
import { SkillsPicker } from "./skills-picker";

/**
 * Settings ▸ Skills, under Account: the skills of an environment, a task or a
 * bot, picked in the page's own picker. It opens on the last pick, and on
 * Personal before the first. It reads the skill store as the person, so it
 * needs no computer, and a computer outside Personal shows it as any other.
 */
export function SkillsSettingsPage(): ReactNode {
  const stored = useSkillsPickStore((state) => state.pick);
  const personal = usePersonalEnvironment(stored === null);
  // Keyed by the account: what the page and the sidebar last settled on
  // belongs to the person who settled it.
  const userId = useAuthStore(signedInUserId);
  if (stored !== null) return <PickedSkillsPage key={userId} pick={stored} />;
  if (personal.environmentId !== null)
    return (
      <PickedSkillsPage
        key={userId}
        pick={environmentPick({
          environmentId: personal.environmentId,
          name: "Personal",
          personal: true,
        })}
      />
    );
  return (
    <SkillsPageShell actions={undefined}>
      {personal.resolved ? (
        <TeamReadFailed
          message="Couldn't read Personal's skills."
          onRetry={personal.retry}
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
 * The page for a pick. The heading and the picker stay whatever the pick's
 * environment answers, so another pick is always one press away; the list is
 * read from the cloud behind that environment's boundary, as every page of an
 * environment's settings is, keyed by it so a pick elsewhere starts afresh.
 */
function PickedSkillsPage(props: { readonly pick: SkillsPick }): ReactNode {
  const { environment } = props.pick;
  const { environmentId } = environment;
  const environments = useEnvironmentListQuery(true).data?.environments;
  useSidebarFollowsPick(props.pick, environments);
  // Use the same descriptor selection as ConfigurationSourceBoundary.
  const descriptor = environments?.find((entry) =>
    environment.personal
      ? entry.ownerKind === "user"
      : entry.environmentId === environmentId &&
        entry.ownerKind === "organization",
  );
  const canAdd = descriptor?.environmentId === environmentId;
  // Add skill opens from the heading but is drawn inside the environment's
  // frame, which knows the computer its built-ins' names are read from.
  const [addingIn, setAddingIn] = useState<string | null>(null);
  const adding = canAdd && addingIn === environmentId;
  if (addingIn !== null && !adding) setAddingIn(null);
  const [newSkillsOpenIn, setNewSkillsOpenIn] = useState<string | null>(null);
  const newSkillsOpen = canAdd && newSkillsOpenIn === environmentId;
  if (newSkillsOpenIn !== null && !newSkillsOpen) setNewSkillsOpenIn(null);
  const newSkillsTriggerRef = useRef<HTMLButtonElement>(null);
  const openNewSkillsControl = (): void => {
    const trigger = newSkillsTriggerRef.current;
    if (trigger === null || trigger.disabled) return;
    trigger.scrollIntoView({ block: "nearest" });
    trigger.focus();
    setNewSkillsOpenIn(environmentId);
  };
  return (
    <SkillsPageShell
      actions={
        <AddSkillButton
          onAdd={canAdd ? () => setAddingIn(environmentId) : null}
        />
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
        {canAdd ? (
          <NewSkillsControl
            key={environmentId}
            environment={environment}
            open={newSkillsOpen}
            onOpenChange={(open) =>
              setNewSkillsOpenIn(open ? environmentId : null)
            }
            triggerRef={newSkillsTriggerRef}
          />
        ) : null}
      </div>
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
        <SkillsForPick
          pick={props.pick}
          onPick={chooseSkillsPick}
          onChangeNewSkills={openNewSkillsControl}
        />
        {adding ? (
          <AddSkillDialog pick={props.pick} onClose={() => setAddingIn(null)} />
        ) : null}
      </CloudPageFrame>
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

/**
 * The sidebar's Environment picker and the page's follow each other. Opening
 * the page, or a pick restored for the account, moves the sidebar to the
 * pick's environment; the person's own picks on the page move both at once
 * (`chooseSkillsPick`). A choice in the sidebar moves the page to that
 * environment, itself rather than a task or bot in it, once the environment
 * is known; a Local row there, a computer whose settings have not moved,
 * shows Personal and is left as chosen.
 */
function useSidebarFollowsPick(
  pick: SkillsPick,
  environments: EnvironmentListResponseV11["environments"] | undefined,
): void {
  const sidebarPick = useEnvironmentPick();
  const sidebarValue = environmentPickValue(sidebarPick);
  const personalId = usePersonalEnvironment(true).environmentId;
  const pickedId = pick.environment.environmentId;
  const pickValue = environmentPickValue(environmentPickFor(pick.environment));
  // The sidebar value the page last settled with; null before the first run.
  const settledSidebar = useRef<string | null>(null);
  const follow = useEffectEvent(() => {
    const shown = environmentShownBy(sidebarPick, personalId, environments);
    if (
      sidebarValue === pickValue ||
      (settledSidebar.current === sidebarValue &&
        shown?.environmentId === pickedId)
    ) {
      settledSidebar.current = sidebarValue;
      return;
    }
    if (
      settledSidebar.current !== null &&
      settledSidebar.current !== sidebarValue
    ) {
      if (shown === null) return;
      settledSidebar.current = sidebarValue;
      if (pick.kind !== "environment" || shown.environmentId !== pickedId)
        useSkillsPickStore.getState().setPick(environmentPick(shown));
      return;
    }
    settledSidebar.current = pickValue;
    useSettingsEnvironmentPickStore
      .getState()
      .setPickUnprompted(environmentPickFor(pick.environment));
  });
  useEffect(() => {
    follow();
  }, [sidebarValue, pickValue, personalId, environments]);
}

/**
 * The environment a sidebar pick shows on the Skills page, once the list of
 * environments names it.
 */
function environmentShownBy(
  sidebarPick: EnvironmentPick,
  personalId: string | null,
  environments: EnvironmentListResponseV11["environments"] | undefined,
): SkillsPickEnvironment | null {
  if (sidebarPick.kind === "unresolved") return null;
  if (sidebarPick.kind === "team") {
    const team = environments?.find(
      (environment) => environment.environmentId === sidebarPick.environmentId,
    );
    return team === undefined
      ? null
      : {
          environmentId: team.environmentId,
          name: team.label,
          personal: false,
        };
  }
  return personalId === null
    ? null
    : { environmentId: personalId, name: "Personal", personal: true };
}
