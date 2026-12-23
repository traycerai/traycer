/**
 * The `bun:test` surface a `bun --preload` test fixture uses, declared locally
 * for the reason `bun-sqlite.d.ts` gives: this package carries no Bun types.
 *
 * Only what `__tests__/support/admission-rename-enospc.ts` calls is declared.
 */
declare module "bun:test" {
  export const mock: {
    module(specifier: string, factory: () => object): void;
  };
}
