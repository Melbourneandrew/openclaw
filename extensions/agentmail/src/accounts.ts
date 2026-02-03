import type { OpenClawConfig } from "openclaw/plugin-sdk";
import { DEFAULT_ACCOUNT_ID, normalizeAccountId } from "openclaw/plugin-sdk";
import type {
  AgentMailAccountConfig,
  AgentMailConfig,
  ResolvedAgentMailAccount,
} from "./types.js";

function listConfiguredAccountIds(cfg: OpenClawConfig): string[] {
  const accounts = (cfg.channels?.agentmail as AgentMailConfig | undefined)
    ?.accounts;
  if (!accounts || typeof accounts !== "object") {
    return [];
  }
  return Object.keys(accounts).filter(Boolean);
}

export function listAgentMailAccountIds(cfg: OpenClawConfig): string[] {
  const ids = listConfiguredAccountIds(cfg);
  if (ids.length === 0) {
    return [DEFAULT_ACCOUNT_ID];
  }
  return ids.toSorted((a, b) => a.localeCompare(b));
}

export function resolveDefaultAgentMailAccountId(cfg: OpenClawConfig): string {
  const config = cfg.channels?.agentmail as AgentMailConfig | undefined;
  if (config?.defaultAccount?.trim()) {
    return config.defaultAccount.trim();
  }
  const ids = listAgentMailAccountIds(cfg);
  if (ids.includes(DEFAULT_ACCOUNT_ID)) {
    return DEFAULT_ACCOUNT_ID;
  }
  return ids[0] ?? DEFAULT_ACCOUNT_ID;
}

function resolveAccountConfig(
  cfg: OpenClawConfig,
  accountId: string
): AgentMailAccountConfig | undefined {
  const accounts = (cfg.channels?.agentmail as AgentMailConfig | undefined)
    ?.accounts;
  if (!accounts || typeof accounts !== "object") {
    return undefined;
  }
  return accounts[accountId] as AgentMailAccountConfig | undefined;
}

// Merges base-level config with account-specific config (account settings override base)
function mergeAgentMailAccountConfig(
  cfg: OpenClawConfig,
  accountId: string
): AgentMailAccountConfig {
  const raw = (cfg.channels?.agentmail ?? {}) as AgentMailConfig;
  // Extract base fields (excluding accounts/defaultAccount which are top-level only)
  const { accounts: _ignored, defaultAccount: _ignored2, ...base } = raw;
  const account = resolveAccountConfig(cfg, accountId) ?? {};
  return { ...base, ...account };
}

export function resolveAgentMailAccount(params: {
  cfg: OpenClawConfig;
  accountId?: string | null;
}): ResolvedAgentMailAccount {
  const accountId = normalizeAccountId(params.accountId);
  const baseEnabled =
    (params.cfg.channels?.agentmail as AgentMailConfig | undefined)?.enabled !==
    false;
  const merged = mergeAgentMailAccountConfig(params.cfg, accountId);
  const accountEnabled = merged.enabled !== false;
  const enabled = baseEnabled && accountEnabled;
  const allowFrom =
    merged.allowFrom?.map((entry) => String(entry).trim()).filter(Boolean) ??
    [];

  return {
    accountId,
    name: merged.name?.trim() || undefined,
    enabled,
    apiKey: merged.apiKey?.trim() || undefined,
    inboxId: merged.inboxId?.trim() || undefined,
    webhookPath: merged.webhookPath?.trim() || undefined,
    webhookUrl: merged.webhookUrl?.trim() || undefined,
    webhookSecret: merged.webhookSecret?.trim() || undefined,
    dmPolicy: merged.dmPolicy,
    allowFrom,
    mediaMaxMb: merged.mediaMaxMb,
    defaultSubject: merged.defaultSubject?.trim() || undefined,
    config: merged,
  };
}
