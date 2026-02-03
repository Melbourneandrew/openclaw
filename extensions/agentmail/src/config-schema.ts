import { buildChannelConfigSchema } from "openclaw/plugin-sdk";
import { z } from "zod";

const allowFromEntry = z.union([z.string(), z.number()]);

const agentMailAccountSchema = z.object({
  name: z.string().optional(),
  enabled: z.boolean().optional(),
  apiKey: z.string().optional(),
  inboxId: z.string().optional(),
  webhookPath: z.string().optional(),
  webhookUrl: z.string().optional(),
  webhookSecret: z.string().optional(),
  dmPolicy: z.enum(["pairing", "allowlist", "open", "disabled"]).optional(),
  allowFrom: z.array(allowFromEntry).optional(),
  mediaMaxMb: z.number().optional(),
  defaultSubject: z.string().optional(),
});

export const AgentMailConfigSchema = agentMailAccountSchema.extend({
  accounts: z.object({}).catchall(agentMailAccountSchema).optional(),
  defaultAccount: z.string().optional(),
});

export const agentMailChannelConfigSchema = buildChannelConfigSchema(
  AgentMailConfigSchema
);
