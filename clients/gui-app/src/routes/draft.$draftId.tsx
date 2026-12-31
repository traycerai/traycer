import { createFileRoute } from "@tanstack/react-router";
import { DraftRoute } from "./draft-route-components";

/**
 * Activate drafts only after commit so preloading leaves UI state untouched.
 * Wait for desktop hydration before treating a missing draft as a redirect.
 * The per-window snapshot can arrive after first render.
 */
export const Route = createFileRoute("/draft/$draftId")({
  // The tabs draw this page: see `defaultPendingMs` in `router.tsx`.
  codeSplitGroupings: [],
  component: DraftRoute,
});
