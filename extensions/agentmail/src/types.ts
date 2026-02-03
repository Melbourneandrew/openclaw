import type { z } from "zod";
import type { AgentMailConfigSchema } from "./config-schema.js";

export type AgentMailConfig = z.infer<typeof AgentMailConfigSchema>;
export type AgentMailAccountConfig = Omit<
  AgentMailConfig,
  "accounts" | "defaultAccount"
>;

export type ResolvedAgentMailAccount = {
  accountId: string;
  name?: string;
  enabled: boolean;
  apiKey?: string;
  inboxId?: string;
  webhookPath?: string;
  webhookUrl?: string;
  webhookSecret?: string;
  dmPolicy?: "pairing" | "allowlist" | "open" | "disabled";
  allowFrom: string[];
  mediaMaxMb?: number;
  defaultSubject?: string;
  config: AgentMailAccountConfig;
};
