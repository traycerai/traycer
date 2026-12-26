import type { ReactNode } from "react";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { useConfigurationName } from "@/components/settings/environment/team-pick-label";
import {
  reachesComputers,
  secretCustodySentence,
  type SecretAudience,
} from "@/lib/sandboxes/secrets-page-copy";

/** Who a secret's value reaches, where one is typed: see `secretCustodySentence`. */
export function SecretCustodyLine(props: {
  readonly audience: SecretAudience;
  readonly testId: string;
}): ReactNode {
  const source = useConfigurationSource();
  const personal =
    source.kind === "host" || source.configuration === "personal";
  const name = useConfigurationName();
  return (
    <p
      className="max-w-[72ch] basis-full text-ui-xs text-muted-foreground"
      data-testid={props.testId}
    >
      {secretCustodySentence(personal, name, props.audience)}
    </p>
  );
}

/**
 * The environment form's: it says who gets a value only where computers do,
 * so nothing for a secret that stays on sandboxes.
 */
export function SecretComputersCustodyLine(props: {
  readonly audience: SecretAudience;
}): ReactNode {
  return reachesComputers(props.audience) ? (
    <SecretCustodyLine
      audience={props.audience}
      testId="secret-computers-custody"
    />
  ) : null;
}

/** The computers that received a value, where a leak is handled. */
export function SecretReceivedLines(props: {
  readonly lines: readonly string[];
}): ReactNode {
  return props.lines.map((line) => (
    <p
      key={line}
      className="max-w-[72ch] text-ui-xs wrap-anywhere text-muted-foreground"
      data-testid="secret-received-by"
    >
      {line}
    </p>
  ));
}
