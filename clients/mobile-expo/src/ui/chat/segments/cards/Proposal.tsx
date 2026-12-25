import type { ReactNode } from "react";
import { OpenCard, SettledCard, verdictOf } from "./kit";

const labels = {
  Trigger: "Proposed trigger",
  Connector: "Proposed connector",
  Dashboard: "Dashboard request",
} as const;

/** Endings that added nothing. */
const quietVerdicts: ReadonlySet<string> = new Set([
  "Dismissed",
  "Removed",
  "Disconnected",
  "Paused",
  "Discarded",
  "Closed",
]);

/** Something an agent proposes and the person takes or leaves. */
export function Proposal({
  kind,
  waiting,
  askedAt,
  verdict,
  subject,
  notice,
  children,
  footer,
}: {
  kind: keyof typeof labels;
  waiting: boolean;
  askedAt: number | null;
  /** How it ended, or `null` while it is open. */
  verdict: string | null;
  subject: string;
  /** Stays in view under the settled row. */
  notice: ReactNode;
  children: ReactNode;
  footer: ReactNode;
}) {
  if (verdict === null)
    return (
      <OpenCard
        label={labels[kind]}
        kind={kind}
        waiting={waiting}
        at={askedAt}
        aside={null}
        footer={footer}
      >
        {children}
      </OpenCard>
    );
  return (
    <SettledCard
      label={labels[kind]}
      kind={kind}
      verdict={{
        ...verdictOf(quietVerdicts.has(verdict) ? "skipped" : "answered"),
        words: verdict,
      }}
      subject={subject}
      mono={false}
      at={null}
      link={null}
      notice={notice}
    >
      {children}
      {footer}
    </SettledCard>
  );
}
