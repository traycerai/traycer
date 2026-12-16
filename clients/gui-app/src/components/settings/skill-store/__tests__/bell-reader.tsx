import { useSkillReviewReader } from "@/hooks/skill-store/use-skill-review-reader";

/**
 * The app mounts the one reader of the changes waiting above every surface;
 * the sidebar's count and the picker's environment counts are read from it.
 */
export function BellReader(): null {
  useSkillReviewReader();
  return null;
}
