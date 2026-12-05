import type { CSSProperties, ReactElement } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { computeInitials } from "@/lib/auth/compute-initials";
import { resolveProfileAccentColor } from "@/lib/providers/profile-accent-color";

/**
 * The one picture of a person in the app: their picture, else their initials
 * on the colour hashed from their id. Every surface shows or labels the name
 * beside it, so the picture itself is decoration. The smallest size has room
 * for one letter.
 */
export function PersonAvatar(props: {
  readonly userId: string | null;
  readonly name: string;
  readonly avatarUrl: string | null;
  readonly size: "xs" | "sm" | "default" | "lg";
}): ReactElement {
  const { name, avatarUrl, size } = props;
  const initials = computeInitials(name, "");
  const color = resolveProfileAccentColor(props.userId ?? name, null);
  return (
    <Avatar
      shape="circle"
      size={size}
      data-testid="person-avatar"
      data-identity="person"
    >
      {avatarUrl === null ? null : <AvatarImage src={avatarUrl} alt="" />}
      <AvatarFallback
        style={
          {
            "--avatar-fill": color,
            "--avatar-fill-dark": color,
          } as CSSProperties
        }
        className="bg-(--avatar-fill) font-semibold text-neutral-950 dark:bg-(--avatar-fill-dark)"
      >
        {size === "xs" ? initials.slice(0, 1) : initials}
      </AvatarFallback>
    </Avatar>
  );
}
