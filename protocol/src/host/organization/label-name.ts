import { foldUnicodeCi } from "../../common/mysql-unicode-ci";

/**
 * The cloud's label-name index compares the legacy MySQL collation and the
 * ordered supplementary characters. Keeping those characters in the folded
 * text is equivalent because their legacy weight is distinct from all BMP
 * weights. Accents, case and trailing spaces retain their legacy equality.
 */
export function labelNameKey(name: string): string {
  return foldUnicodeCi(name, "preserve");
}
