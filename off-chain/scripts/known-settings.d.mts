// Types of ./known-settings.mjs (used by the tests).
type SettingsDeployment = {
  seedUtxo: { txHash: string; outputIndex: number };
  authKeyHash: string;
  applyDelay: number;
};
export const PUBLIC_NETWORKS: string[];
export function settingsEntry(value: unknown): SettingsDeployment | null;
export function readKnownSettings(dir: string): Record<string, SettingsDeployment>;
export function knownSettingsModule(table: Record<string, SettingsDeployment>): string;
