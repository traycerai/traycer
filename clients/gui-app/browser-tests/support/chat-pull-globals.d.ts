export type RoleChangesSent = ReadonlyArray<"preview" | "change">;

declare global {
  interface Window {
    __roleChangesSent?: RoleChangesSent;
  }
}
