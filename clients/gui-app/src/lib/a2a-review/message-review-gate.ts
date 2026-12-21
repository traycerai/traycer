/**
 * Whether this build offers the screening policy editor. The review queue
 * is also accessible in release builds.
 *
 * The build alone: the editor also needs a team environment, a current Admin
 * and a verified session, which each surface checks for itself.
 */
export function messageReviewEditorSupported(): boolean {
  return import.meta.env.DEV;
}
