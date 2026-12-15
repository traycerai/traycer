import type {
  EnvironmentSandboxOption,
  EnvironmentSecretsNetworkPolicyView,
  SecretAccessMode,
} from "@/hooks/environment/team/use-secret-scoped-access";

export interface SecretInlineAccessEditorProps {
  readonly secretName: string;
  readonly accessMode: SecretAccessMode;
  readonly editable: boolean;
  readonly environmentDomainLimits: boolean;
  readonly configurationName: string;
  readonly networkPolicy?: EnvironmentSecretsNetworkPolicyView | null;
  readonly capabilitiesLoaded?: boolean;
  readonly canManageScopedAccess: boolean;
  readonly boundHostId: string | null;
  readonly boundSandboxLabel: string | null;
  readonly savedPatterns: readonly string[];
  readonly fixedDestinations: readonly string[];
  readonly sandboxes: readonly EnvironmentSandboxOption[];
  readonly isLoadingAccess: boolean;
  readonly isSaving: boolean;
  readonly errorText: string | null;
  readonly onSaveAccess: (input: {
    readonly hostId: string | null;
    readonly patterns: readonly string[];
  }) => Promise<void> | void;
  readonly onCancel: () => void;
}
