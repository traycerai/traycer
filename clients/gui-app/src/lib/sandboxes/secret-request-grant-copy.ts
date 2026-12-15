export const SECRET_REQUEST_ACTIONS_ROW_CLASS =
  "flex w-full min-w-0 flex-row flex-nowrap items-center justify-end gap-1.5 pt-0.5 min-[0px]:max-[20rem]:flex-wrap";

export function sandboxShortLabel(sandboxLabel: string | null): string {
  if (sandboxLabel === null) return "this sandbox";
  return /\bsandbox$/i.test(sandboxLabel)
    ? sandboxLabel.replace(/\s+sandbox$/i, "")
    : sandboxLabel;
}

export function environmentDisplayLabel(input: {
  readonly environmentKind: "personal" | "team";
  readonly teamName: string | null;
}): string {
  if (input.environmentKind === "team") {
    return input.teamName ?? "this team";
  }
  return "Personal";
}

/** Legacy scoped linked-review only — not used for environment missing-key saves. */
export function allowPrimaryButtonLabel(sandboxLabel: string | null): string {
  return `Allow for ${sandboxShortLabel(sandboxLabel)}`;
}

/** Legacy scoped linked-review only. */
export function linkedReviewHeading(sandboxLabel: string | null): string {
  const sandbox = sandboxShortLabel(sandboxLabel);
  return `Allow ${sandbox} to use this key?`;
}

export function missingNamedKeyHeading(_secretName: string): string {
  return "Add the missing key";
}

export function missingKeyNeedLine(input: {
  readonly secretName: string | null;
  readonly destinationLabel: string | null;
}): string {
  if (input.secretName !== null) {
    return "The agent needs this key for this task.";
  }
  const destination = input.destinationLabel ?? "this service";
  return `The agent needs a key to reach ${destination}.`;
}

export function missingKeyAudienceLine(environmentLabel: string): string {
  return `Saving makes this key available to all sandboxes in ${environmentLabel}.`;
}

export function createFormHeading(environmentLabel: string): string {
  return `Add secret to ${environmentLabel}`;
}

export function createFormAudienceLine(environmentLabel: string): string {
  return `All current and future sandboxes in ${environmentLabel} can use this key.`;
}
