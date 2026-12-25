import { useEffect, useRef } from "react";
import { useReadable } from "../../../live/directory/use-readable";
import { useSkillNews } from "../../inbox/skills/useSkillNews";
import { Count } from "../../parts";
import { useSettings } from "../../settings/frame";
import { waitingSignature } from "./bulk";
import { useSkillLists } from "./lists";
import { environmentOf } from "./scope";

/** Beside Skills in Settings: how many skills wait for this person to decide. */
export function SkillsWaitingCount() {
  const { computer, environments } = useSettings();
  const waiting = useReadable(useSkillNews(computer).waiting);
  const environment = environmentOf(environments);
  return (
    <Count
      value={
        environment === null ? 0 : (waiting.get(environment.environmentId) ?? 0)
      }
    />
  );
}

/** Has the bell and the count read again once what waits here has changed. */
export function NewsKeptCurrent() {
  const { computer } = useSettings();
  const news = useSkillNews(computer);
  const waits =
    useSkillLists().read?.waiting.map(waitingSignature).join(" ") ?? null;
  const known = useRef(waits);
  useEffect(() => {
    if (known.current !== null && known.current !== waits)
      void news.refresh().catch(() => undefined);
    known.current = waits;
  }, [news, waits]);
  return null;
}
