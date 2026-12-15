import type { SecretRequestResolveOutcome } from "@/hooks/sandboxes/use-secret-request-resolve-mutation";

export function secretNameTakenChooserError(
  outcome: Extract<SecretRequestResolveOutcome, { kind: "conflict" }>,
): string {
  const existingName = outcome.existingSecretName;
  if (existingName !== null) {
    return `A secret named ${existingName} is already saved in this environment.`;
  }
  if (outcome.message.length > 0) {
    return outcome.message;
  }
  return "That secret name is already saved in this environment.";
}
