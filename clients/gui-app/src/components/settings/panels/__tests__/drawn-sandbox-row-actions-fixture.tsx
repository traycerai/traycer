import { useState, type ComponentProps, type ReactNode } from "react";
import {
  SandboxRowActions,
  type SandboxRowUse,
} from "@/components/settings/panels/sandbox-row-actions";
import { SandboxRowLayout } from "@/components/settings/panels/sandbox-row-layout";
import {
  sandboxRowCost,
  sandboxRowName,
  sandboxRowPurpose,
  sandboxRowStatus,
} from "@/lib/sandboxes/sandbox-row-lines";
import { createSandboxRowFactsStore } from "@/stores/sandboxes/sandbox-row-facts-store";

type RowProps = Omit<
  ComponentProps<typeof SandboxRowActions>,
  "facts" | "listFailed" | "children"
>;

/** What the list draws for a row whose host has reported no sessions yet. */
export function DrawnSandboxRow(
  props: RowProps & { readonly use: SandboxRowUse },
): ReactNode {
  const { summary, configuration, credits, now } = props;
  return (
    <SandboxRowLayout
      name={sandboxRowName(summary, props.pod)}
      purpose={sandboxRowPurpose(summary, configuration, null)}
      status={sandboxRowStatus({
        summary,
        outcome: props.use.outcome,
        sessions: { kind: "unknown" },
        unreachable: props.unreachable,
        resumePending: false,
        setupFailed:
          props.settingsFailed || summary.guestConfigured === false
            ? { applied: 0, total: 0 }
            : null,
        credits,
        payerLost: false,
        viewerUserId: null,
        now,
      })}
      cost={sandboxRowCost(summary, credits, null)}
      menu={props.use.menu}
      fold={null}
      tick="none"
      onTick={() => undefined}
    />
  );
}

/** One row with no list around it, whose list read did not fail. */
export function DrawnSandboxRowActions(props: RowProps): ReactNode {
  const [facts] = useState(createSandboxRowFactsStore);
  return (
    <SandboxRowActions {...props} facts={facts} listFailed={false}>
      {(use) => <DrawnSandboxRow {...props} use={use} />}
    </SandboxRowActions>
  );
}
