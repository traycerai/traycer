/**
 * Docs: see ../SETTINGS.md (Personal ▸ Notices).
 * Update that file whenever this settings surface changes.
 */
import { useContext, useState, type ReactNode } from "react";
import type { EnvironmentNotice } from "@traycer/protocol/host/environment-schemas";
import {
  noticeText,
  undoRefusalText,
} from "@/components/settings/host-scope/host-access-model";
import { PersonalPageContext } from "@/components/settings/personal/personal-page-context";
import { itemLabel } from "@/components/settings/personal/personal-page-status";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useEnvironmentUndoMutation } from "@/hooks/environment/use-environment-undo-mutation";
import { useCanEditConfiguration } from "@/components/settings/environment/configuration-source";
/**
 * In a Personal page header: convergence notices with Undo.
 */
export function PersonalPageNotices(): ReactNode {
  const value = useContext(PersonalPageContext);
  const canEdit = useCanEditConfiguration();
  if (value === null || value.notices.length === 0) return null;
  const { client } = value;
  if (client === null) return null;
  return (
    <ul
      className="flex max-w-[72ch] flex-col gap-1.5"
      data-testid="personal-page-notices"
    >
      {value.notices.map((notice) => (
        <NoticeRow
          key={notice.noticeId}
          notice={notice}
          canUndo={value.section !== "permissions" || canEdit}
        />
      ))}
    </ul>
  );
}

const ROW_CLASS =
  "flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 rounded-md border border-border/60 bg-foreground/3 px-3 py-1.5 text-ui-sm";

function NoticeRow(props: {
  readonly notice: EnvironmentNotice;
  readonly canUndo: boolean;
}): ReactNode {
  const { notice } = props;
  const label = itemLabel(notice);
  const [refusal, setRefusal] = useState<string | null>(null);
  const undo = useEnvironmentUndoMutation();
  return (
    <li className={ROW_CLASS} data-testid="personal-notice">
      <span className="min-w-0 text-foreground">
        {noticeText(notice)}
        {refusal === null ? null : (
          <span
            className="block text-ui-xs text-warning-foreground"
            data-testid="personal-notice-refusal"
          >
            {refusal}
          </span>
        )}
      </span>
      {notice.undoAvailable ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="shrink-0"
          disabled={undo.isPending || !props.canUndo}
          onClick={() => {
            if (!props.canUndo) return;
            undo.mutate(
              { noticeId: notice.noticeId },
              {
                onSuccess: (outcome) =>
                  setRefusal(undoRefusalText(outcome, label)),
              },
            );
          }}
        >
          Undo
          {undo.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : null}
        </Button>
      ) : null}
    </li>
  );
}
