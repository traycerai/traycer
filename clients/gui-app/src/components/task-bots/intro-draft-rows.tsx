import type { ReactNode } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import {
  SIDE_TAB_ACTIVE_CLASS,
  SIDE_TAB_HOVER_CLASS,
  SIDE_TAB_TITLE_CLASS,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { draftPathname } from "@/lib/routes";
import { navigateToTabIntent } from "@/lib/tab-navigation";
import { draftTabIntent } from "@/lib/tab-navigation/intents";
import { cn } from "@/lib/utils";
import { FactoryBadge } from "./factory-badge";
import { draftSectionKey } from "./intro-draft-list";
import {
  useOpenIntroDrafts,
  type IntroDraft,
  type IntroDraftKind,
} from "./intro-drafts";

/**
 * The open new-task or new-factory drafts of one section: a new task first in
 * its section, a new factory last.
 */
export function IntroDraftRows(props: {
  readonly sectionKey: string;
  readonly at: "start" | "end";
}): ReactNode {
  const drafts = useOpenIntroDrafts();
  const kind: IntroDraftKind = props.at === "start" ? "task" : "factory";
  const own = drafts.filter(
    (draft) =>
      draft.kind === kind &&
      draftSectionKey(draft.kind, draft.environment.id) === props.sectionKey,
  );
  if (own.length === 0) return null;
  return own.map((draft) => (
    <IntroDraftRow key={draft.draftId} draft={draft} />
  ));
}

function IntroDraftRow(props: { readonly draft: IntroDraft }): ReactNode {
  const navigate = useNavigate();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const selected = pathname === draftPathname(props.draft.draftId);
  const factory = props.draft.kind === "factory";
  return (
    <button
      type="button"
      data-testid="task-list-draft-row"
      data-selected={selected ? true : undefined}
      className={cn(
        "flex h-8 min-w-0 items-center gap-2 rounded-lg px-2 text-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        selected ? SIDE_TAB_ACTIVE_CLASS : SIDE_TAB_HOVER_CLASS,
      )}
      onClick={() => {
        navigateToTabIntent(
          navigate,
          draftTabIntent(props.draft.draftId),
          undefined,
        );
      }}
    >
      {factory ? <FactoryBadge color={null} className={undefined} /> : null}
      <span className={cn(SIDE_TAB_TITLE_CLASS, "min-w-0 flex-1 truncate")}>
        {factory ? "New factory" : "New task"}
      </span>
      <span className="shrink-0 text-ui-xs text-muted-foreground">draft</span>
    </button>
  );
}
