// Source of truth: `VITE_TRAYCER_OSS_REPO` baked at build time. Keep the
// fallback empty so a missing build var fails loudly (broken link) instead of
// silently routing user reports at a placeholder repo.
const TRAYCER_OSS_REPO: string = import.meta.env.VITE_TRAYCER_OSS_REPO ?? "";

/**
 * Match GitHub template field IDs exactly. Only Electron main's
 * `support:buildPublicDraft` supplies the public text.
 */
export interface PublicIssueDraftBugFields {
  readonly "what-happened": string;
  readonly version: string;
  readonly os: string;
  readonly component: string;
  readonly repro: string;
}

export interface PublicIssueDraftFeatureRequestFields {
  readonly problem: string;
  readonly proposal: string;
  readonly alternatives: string;
  readonly component: string;
}

export interface PublicIssueDraftGeneralFields {
  readonly details: string;
}

export type PublicIssueDraft =
  | {
      readonly template: "bug_report.yml";
      readonly title: string;
      readonly fields: PublicIssueDraftBugFields;
    }
  | {
      readonly template: "feature_request.yml";
      readonly title: string;
      readonly fields: PublicIssueDraftFeatureRequestFields;
    }
  | {
      readonly template: "general.yml";
      readonly title: string;
      readonly fields: PublicIssueDraftGeneralFields;
    };

/**
 * Keep composition, scrubbing and the 8 KiB URL limit in Electron main's
 * `support-public-draft.ts`. Never compose fallback text in the renderer.
 * Omit `labels` so template defaults such as `triage` survive.
 */
export function buildGitHubIssueUrl(draft: PublicIssueDraft): string {
  const params = new URLSearchParams(issueFormParams(draft));
  return `${TRAYCER_OSS_REPO}/issues/new?${params.toString()}`;
}

function issueFormParams(draft: PublicIssueDraft): Record<string, string> {
  return {
    template: draft.template,
    title: draft.title,
    ...draft.fields,
  };
}
