import type { ComputerClient } from "../../../client";
import { useSession } from "../../auth/session";
import { noSkillNews, skillNewsOf, type SkillNews } from "./news";

/** The signed-in person's skill news. The sample workspace has none. */
export function useSkillNews({ remote }: ComputerClient): SkillNews {
  const session = useSession();
  return remote && session.kind === "signed-in"
    ? skillNewsOf(session.signedIn)
    : noSkillNews;
}
