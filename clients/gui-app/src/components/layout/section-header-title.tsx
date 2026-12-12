import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A stacked section's title as the task sidebar and the task list draw it:
 * the section's icon, its name in capitals with its count after it, and a
 * line under the name.
 */
export function SectionHeaderTitle(props: {
  readonly icon: LucideIcon;
  readonly title: string;
  /** What follows the name on its line; `null` for nothing. */
  readonly count: ReactNode;
  /** The line under the name; `null` for none. */
  readonly subtitle: ReactNode;
  /**
   * Whether the icon gives way first when the row is under 14rem, which
   * needs the row to be a container (`@container`).
   */
  readonly iconGivesWay: boolean;
}): ReactNode {
  const { icon: Icon } = props;
  const title = (
    <p className="truncate text-ui-xs font-normal uppercase tracking-wide text-muted-foreground">
      {props.title}
    </p>
  );
  return (
    <>
      <Icon
        aria-hidden
        className={cn(
          "size-4 shrink-0 text-muted-foreground/80",
          props.iconGivesWay && "@max-[14rem]:hidden",
        )}
      />
      <div className="min-w-0">
        {props.count === null ? (
          title
        ) : (
          <div className="flex min-w-0 items-center gap-1.5">
            {title}
            {props.count}
          </div>
        )}
        {props.subtitle}
      </div>
    </>
  );
}
