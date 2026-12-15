import type { SecretRequestCanonicalDetail } from "@/lib/sandboxes/secret-request-view-model";

export type LinkedGrantRequestCanonical = SecretRequestCanonicalDetail & {
  readonly secretName: string;
};

export function resolveLinkedGrantRequestCanonical(
  canLinked: boolean,
  canonical: SecretRequestCanonicalDetail | null,
): LinkedGrantRequestCanonical | null {
  if (!canLinked || canonical === null) {
    return null;
  }
  const secretName = canonical.secretName;
  if (secretName === null) {
    return null;
  }
  return { ...canonical, secretName };
}

export function resolveMissingSummaryCanonical(
  canAddNamedMissing: boolean,
  canChooseMissing: boolean,
  canonical: SecretRequestCanonicalDetail | null,
): SecretRequestCanonicalDetail | null {
  if (!canAddNamedMissing && !canChooseMissing) {
    return null;
  }
  return canonical;
}

export function isGrantRequestDetailLoading(
  isFetching: boolean | undefined,
  canonical: SecretRequestCanonicalDetail | null,
): boolean {
  return isFetching === true && canonical === null;
}

export function grantRequestSupportsCreateAndLink(
  canonical: SecretRequestCanonicalDetail | null,
): boolean {
  return canonical?.supportsCreateAndLink === true;
}
