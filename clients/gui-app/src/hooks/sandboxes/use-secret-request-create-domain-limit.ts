import { useState } from "react";
import {
  toggleSecretDomainPatternSubdomains,
  validateSingleSecretDomainPattern,
} from "@/lib/sandboxes/secret-domain-patterns";
import { destinationHostPattern } from "@/lib/sandboxes/secret-request-environment-reach";

export function useSecretRequestCreateDomainLimit(input: {
  readonly destinationLabel: string | null;
}): {
  readonly limitEnabled: boolean;
  readonly setLimitEnabled: (value: boolean) => void;
  readonly includeSubdomains: boolean;
  readonly setIncludeSubdomains: (value: boolean) => void;
  readonly resolvePatterns: () => readonly string[];
} {
  const [limitEnabled, setLimitEnabled] = useState(false);
  const [includeSubdomains, setIncludeSubdomains] = useState(false);
  const basePattern = destinationHostPattern(input.destinationLabel);

  const resolvePatterns = (): readonly string[] => {
    if (!limitEnabled || basePattern === null) return [];
    if (!includeSubdomains) return [basePattern];
    const toggled = toggleSecretDomainPatternSubdomains(basePattern, true);
    const verdict = validateSingleSecretDomainPattern(toggled);
    return verdict.kind === "valid"
      ? [verdict.parsed.canonical]
      : [basePattern];
  };

  return {
    limitEnabled,
    setLimitEnabled,
    includeSubdomains,
    setIncludeSubdomains,
    resolvePatterns,
  };
}
