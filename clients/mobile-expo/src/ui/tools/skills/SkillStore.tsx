import { useEffect, useEffectEvent, useMemo } from "react";
import { NO_TICKS } from "@/components/settings/skill-store/skill-list-view";
import { botPlaceOf } from "@/lib/skill-store/skill-applies-to";
import {
  acknowledgeSettingsOpenIntent,
  useSettingsOpenIntent,
  type SkillPageAsked,
  type SkillReviewAsked,
} from "@/stores/tabs/settings-open-intent-store";
import { useSession } from "../../auth/session";
import { Note, Page } from "../../settings/controls";
import { useSettings } from "../../settings/frame";
import { Activity } from "./Activity";
import { NeedsApproval } from "./NeedsApproval";
import { NewsKeptCurrent } from "./news";
import { Review } from "./Review";
import {
  environmentOf,
  SkillScope,
  useSkillPages,
  type SkillPages,
} from "./scope";
import { botSkillsTitle, SkillList } from "./SkillList";
import { SkillPage } from "./SkillPage";
import { SkillVersion } from "./SkillVersion";
import { ReadFailed, Spinner } from "./status";

/** Settings › Skills. */
export function SkillStoreScreen() {
  const session = useSession();
  const { environments } = useSettings();
  const found = environmentOf(environments);
  const id = found?.environmentId;
  const name = found?.name;
  const personal = found?.personal;
  const environment = useMemo(
    () =>
      id === undefined || name === undefined || personal === undefined
        ? null
        : { environmentId: id, name, personal },
    [id, name, personal],
  );
  if (session.kind !== "signed-in")
    return (
      <Page>
        <Note>Sign in to see your skills.</Note>
      </Page>
    );
  if (environments.state !== "ready" || environment === null)
    return (
      <Page>
        {environments.state === "loading" ? (
          <Spinner label="Loading environments" />
        ) : (
          <ReadFailed
            message="Couldn't load your environments."
            retry={environments.retry}
          />
        )}
      </Page>
    );
  return (
    <SkillScope
      key={`${session.signedIn.userId}:${environment.environmentId}`}
      environment={environment}
    >
      <Asked environmentId={environment.environmentId} />
      <NewsKeptCurrent />
      <SkillList bot={null} ticks={NO_TICKS} />
    </SkillScope>
  );
}

/** Opens what a notification, a chat or a bot asked this page for, once. */
function Asked({ environmentId }: { environmentId: string }) {
  const pages = useSkillPages();
  const intent = useSettingsOpenIntent("skills");
  const asked = intent?.review ?? intent?.page ?? null;
  const id = asked?.environmentId === environmentId ? intent?.id : undefined;
  const open = useEffectEvent(() => {
    if (id === undefined) return;
    acknowledgeSettingsOpenIntent(id);
    if (intent?.review) openSkillAsked(pages, intent.review);
    else if (intent?.page) openPageAsked(pages, intent.page);
  });
  useEffect(() => {
    if (id !== undefined) open();
  }, [id]);
  return null;
}

function openSkillAsked(
  pages: SkillPages,
  { skillId, opens }: SkillReviewAsked,
): void {
  switch (opens.kind) {
    case "skill":
      pages.push("Skill", <SkillPage skillId={skillId} />);
      return;
    case "review":
      pages.push(
        "Review",
        <Review skillId={skillId} version={opens.version} />,
      );
      return;
    case "history":
      pages.push(
        "Skill",
        <SkillVersion skillId={skillId} version={opens.version} />,
      );
  }
}

function openPageAsked(pages: SkillPages, { opens }: SkillPageAsked): void {
  if (opens === "activity") pages.push("Activity", <Activity />);
  else if (opens === "needs approval")
    pages.push("Needs approval", <NeedsApproval />);
  else {
    const bot = botPlaceOf(opens.skillsOf);
    pages.push(botSkillsTitle(bot), <SkillList bot={bot} ticks={NO_TICKS} />);
  }
}
