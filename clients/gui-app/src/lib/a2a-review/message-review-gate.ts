/**
 * Whether this build offers message review's settings editor, and so whether
 * anything may point to it. Development builds only, until its activation.
 *
 * The build alone: the editor also needs a team environment, a current Admin
 * and a verified session, which each surface checks for itself.
 */
export function messageReviewEditorSupported(): boolean {
  return import.meta.env.DEV;
}
