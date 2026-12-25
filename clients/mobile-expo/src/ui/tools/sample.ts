export interface SampleShell {
  id: string;
  title: string;
  cwd: string;
}
export const sampleShells: SampleShell[] = [
  { id: "shop", title: "storefront · bun", cwd: "~/storefront" },
  { id: "test", title: "Checkout tests", cwd: "~/storefront" },
];
