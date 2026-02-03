import type {
  ChannelAccountSnapshot,
  ChannelDock,
  ChannelPlugin,
} from "openclaw/plugin-sdk";
import {
  DEFAULT_ACCOUNT_ID,
  buildChannelConfigSchema,
  deleteAccountFromConfigSection,
  formatPairingApproveHint,
  PAIRING_APPROVED_MESSAGE,
  setAccountEnabledInConfigSection,
} from "openclaw/plugin-sdk";
import {
  listAgentMailAccountIds,
  resolveAgentMailAccount,
  resolveDefaultAgentMailAccountId,
} from "./accounts.js";
import { normalizeEmailAddress, normalizeEmailTarget } from "./addresses.js";
import { getAgentMailClient } from "./client.js";
import { AgentMailConfigSchema } from "./config-schema.js";
import { buildHtmlFromText } from "./email-format.js";
import { agentMailOutboundAdapter } from "./outbound.js";
import type { ResolvedAgentMailAccount } from "./types.js";

const meta = {
  id: "agentmail",
  label: "Email (AgentMail)",
  selectionLabel: "Email (AgentMail)",
  docsPath: "/channels/agentmail",
  docsLabel: "agentmail",
  blurb: "Email inboxes and webhooks powered by AgentMail.",
  aliases: ["agentmail", "email-agentmail", "mail"],
  order: 76,
  quickstartAllowFrom: true,
};

// Shared message tool hints for both dock and plugin
const MESSAGE_TOOL_HINTS = [
  "- AgentMail (email) sessions: your replies are automatically sent via email. Do NOT use the `message` tool to reply in the current conversation (it will create duplicate emails).",
  "- Use `message(action=send)` only for proactive emails to new recipients or different threads.",
  "- Email targets: use email addresses (e.g., `user@example.com`) or AgentMail inbox IDs.",
];

function normalizeAgentMailTarget(raw: string): string | undefined {
  return normalizeEmailTarget(raw);
}

export const agentMailDock: ChannelDock = {
  id: "agentmail",
  capabilities: {
    chatTypes: ["direct", "group"],
    media: true,
    blockStreaming: true,
  },
  config: {
    resolveAllowFrom: ({ cfg, accountId }) =>
      resolveAgentMailAccount({ cfg: cfg, accountId }).config.allowFrom?.map(
        String
      ),
    formatAllowFrom: ({ allowFrom }) =>
      allowFrom
        .map((entry) => normalizeEmailAddress(String(entry)) ?? "")
        .filter(Boolean),
  },
  agentPrompt: {
    messageToolHints: () => MESSAGE_TOOL_HINTS,
  },
};

export const agentMailPlugin: ChannelPlugin<ResolvedAgentMailAccount> = {
  id: "agentmail",
  meta,
  capabilities: {
    chatTypes: ["direct", "group"],
    media: true,
    reactions: false,
    threads: false,
    polls: false,
    nativeCommands: false,
    blockStreaming: true,
  },
  agentPrompt: {
    messageToolHints: () => MESSAGE_TOOL_HINTS,
  },
  reload: { configPrefixes: ["channels.agentmail"] },
  configSchema: buildChannelConfigSchema(AgentMailConfigSchema),
  config: {
    listAccountIds: (cfg) => listAgentMailAccountIds(cfg),
    resolveAccount: (cfg, accountId) =>
      resolveAgentMailAccount({ cfg: cfg, accountId }),
    defaultAccountId: (cfg) => resolveDefaultAgentMailAccountId(cfg),
    setAccountEnabled: ({ cfg, accountId, enabled }) =>
      setAccountEnabledInConfigSection({
        cfg: cfg,
        sectionKey: "agentmail",
        accountId,
        enabled,
        allowTopLevel: true,
      }),
    deleteAccount: ({ cfg, accountId }) =>
      deleteAccountFromConfigSection({
        cfg: cfg,
        sectionKey: "agentmail",
        accountId,
        clearBaseFields: [
          "apiKey",
          "inboxId",
          "name",
          "webhookPath",
          "webhookSecret",
          "webhookUrl",
        ],
      }),
    isConfigured: (account) =>
      Boolean(account.apiKey?.trim() && account.inboxId?.trim()),
    describeAccount: (account): ChannelAccountSnapshot => ({
      accountId: account.accountId,
      name: account.name,
      enabled: account.enabled,
      configured: Boolean(account.apiKey?.trim() && account.inboxId?.trim()),
    }),
    resolveAllowFrom: ({ cfg, accountId }) =>
      resolveAgentMailAccount({ cfg: cfg, accountId }).config.allowFrom?.map(
        String
      ),
    formatAllowFrom: ({ allowFrom }) =>
      allowFrom
        .map((entry) => normalizeEmailAddress(String(entry)) ?? "")
        .filter(Boolean),
  },
  security: {
    resolveDmPolicy: ({ cfg, accountId, account }) => {
      const resolvedAccountId =
        accountId ?? account.accountId ?? DEFAULT_ACCOUNT_ID;
      const useAccountPath = Boolean(
        cfg.channels?.agentmail?.accounts?.[resolvedAccountId]
      );
      const basePath = useAccountPath
        ? `channels.agentmail.accounts.${resolvedAccountId}.`
        : "channels.agentmail.";
      return {
        policy: account.config.dmPolicy ?? "pairing",
        allowFrom: account.config.allowFrom ?? [],
        policyPath: `${basePath}dmPolicy`,
        allowFromPath: basePath,
        approveHint: formatPairingApproveHint("agentmail"),
        normalizeEntry: (raw) => normalizeEmailAddress(raw) ?? raw,
      };
    },
  },
  messaging: {
    normalizeTarget: normalizeAgentMailTarget,
    targetResolver: {
      looksLikeId: (raw) => Boolean(normalizeEmailAddress(raw)),
      hint: "name@example.com",
    },
  },
  pairing: {
    idLabel: "emailAddress",
    normalizeAllowEntry: (entry) => normalizeEmailAddress(entry) ?? entry,
    notifyApproval: async ({ cfg, id }) => {
      const account = resolveAgentMailAccount({
        cfg: cfg,
        accountId: DEFAULT_ACCOUNT_ID,
      });
      if (!account.apiKey || !account.inboxId) {
        throw new Error("AgentMail apiKey and inboxId are required");
      }
      const target = normalizeEmailAddress(id);
      if (!target) {
        throw new Error("AgentMail pairing target is missing");
      }
      const client = getAgentMailClient(account.apiKey);
      const text = PAIRING_APPROVED_MESSAGE;
      await client.inboxes.messages.send(account.inboxId, {
        to: target,
        subject: "OpenClaw pairing approved",
        text,
        html: buildHtmlFromText(text),
      });
    },
  },
  outbound: agentMailOutboundAdapter,
  status: {
    defaultRuntime: {
      accountId: DEFAULT_ACCOUNT_ID,
      running: false,
      lastStartAt: null,
      lastStopAt: null,
      lastError: null,
    },
    buildAccountSnapshot: ({ account, runtime }) => ({
      accountId: account.accountId,
      name: account.name,
      enabled: account.enabled,
      configured: Boolean(account.apiKey?.trim() && account.inboxId?.trim()),
      running: runtime?.running ?? false,
      lastStartAt: runtime?.lastStartAt ?? null,
      lastStopAt: runtime?.lastStopAt ?? null,
      lastError: runtime?.lastError ?? null,
      mode: "webhook",
      lastInboundAt: runtime?.lastInboundAt ?? null,
      lastOutboundAt: runtime?.lastOutboundAt ?? null,
      dmPolicy: account.config.dmPolicy ?? "pairing",
    }),
  },
  gateway: {
    startAccount: async (ctx) => {
      const { account } = ctx;
      if (!account.apiKey || !account.inboxId) {
        throw new Error("AgentMail apiKey and inboxId are required");
      }
      if (!account.webhookSecret) {
        throw new Error("AgentMail webhookSecret is required");
      }
      const { registerAgentMailWebhookTarget } = await import("./monitor.js");
      const path = resolveWebhookPath(account.webhookPath, account.webhookUrl);
      if (!path) {
        throw new Error("AgentMail webhookPath or webhookUrl is required");
      }
      const unregister = registerAgentMailWebhookTarget({
        accountId: account.accountId,
        secret: account.webhookSecret,
        path,
      });
      ctx.setStatus({
        accountId: account.accountId,
        running: true,
      });
      ctx.abortSignal.addEventListener(
        "abort",
        () => {
          unregister();
          ctx.setStatus({
            accountId: account.accountId,
            running: false,
            lastStopAt: Date.now(),
          });
        },
        { once: true }
      );
    },
  },
};

// Extracts and normalizes webhook path (ensures leading slash, removes trailing slash)
function resolveWebhookPath(
  webhookPath?: string,
  webhookUrl?: string
): string | null {
  // Prefer explicit path
  const trimmedPath = webhookPath?.trim();
  if (trimmedPath) {
    return normalizePath(trimmedPath);
  }

  // Fallback: extract path from full URL
  if (webhookUrl?.trim()) {
    try {
      const parsed = new URL(webhookUrl);
      return normalizePath(parsed.pathname || "/");
    } catch {
      return null;
    }
  }

  return null;
}

// Ensures path starts with "/" and removes trailing "/"
function normalizePath(path: string): string {
  const withLeadingSlash = path.startsWith("/") ? path : `/${path}`;
  return withLeadingSlash.endsWith("/") && withLeadingSlash.length > 1
    ? withLeadingSlash.slice(0, -1)
    : withLeadingSlash;
}
