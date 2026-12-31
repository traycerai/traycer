import type { CSSProperties, ReactNode } from "react";
import { githubAccountName } from "@traycer/protocol/environment/github-account-view";
import { computeInitials } from "@/lib/auth/compute-initials";
import { resolveProfileAccentColor } from "@/lib/providers/profile-accent-color";
import { cn } from "@/lib/utils";

/**
 * A GitHub account's initials: a person is a circle, an organization a
 * square. Its name always stands beside it.
 */
export function GithubAvatar(props: {
  readonly login: string | null;
  readonly organization: boolean;
}): ReactNode {
  const name = githubAccountName(props.login);
  const words = name.split("-").filter((word) => word !== "");
  return (
    <span
      aria-hidden
      data-slot="github-avatar"
      className={cn(
        "grid size-7 shrink-0 place-items-center bg-(--avatar-fill) text-ui-xs font-bold text-black",
        props.organization ? "rounded-md" : "rounded-full",
      )}
      style={
        {
          "--avatar-fill": resolveProfileAccentColor(name, null),
        } as CSSProperties
      }
    >
      {words.length > 1
        ? computeInitials(words.join(" "), "")
        : name.slice(0, 1).toUpperCase()}
    </span>
  );
}
