export const RUN_ROOT_KEY = "traycerRunRoot";

declare module "vitest" {
  export interface ProvidedContext {
    [RUN_ROOT_KEY]: string;
  }
}
