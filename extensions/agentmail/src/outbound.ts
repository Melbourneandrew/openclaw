import type {
  ChannelOutboundAdapter,
  OutboundDeliveryResult,
} from "openclaw/plugin-sdk";
import { resolveAgentMailAccount } from "./accounts.js";
import { normalizeEmailTarget } from "./addresses.js";
import { getAgentMailClient } from "./client.js";
import { buildHtmlFromText } from "./email-format.js";
import { guessFilenameFromUrl } from "./filename-utils.js";
import { normalizeOutboundText } from "./message-normalize.js";
import { getAgentMailRuntime } from "./runtime.js";

const DEFAULT_MEDIA_MAX_MB = 10;
const DEFAULT_SUBJECT = "OpenClaw Email";

type AgentMailAttachment = {
  content: string;
  filename: string;
  contentType?: string;
};

// Describes the shape of a value for debugging/error messages
function describePayloadShape(value: unknown): string {
  if (value == null) {
    return "null";
  }
  if (Array.isArray(value)) {
    const types = value
      .map((entry) => (entry == null ? "null" : typeof entry))
      .filter(Boolean)
      .slice(0, 6)
      .join(",");
    return `array[len=${value.length} types=${types}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>)
      .slice(0, 8)
      .join(",");
    return `object{${keys}}`;
  }
  return typeof value;
}

function resolveMessageId(result: unknown): string | undefined {
  if (!result || typeof result !== "object") {
    return undefined;
  }
  const record = result as Record<string, unknown>;
  const messageId = record.messageId ?? record.message_id ?? record.id;
  return typeof messageId === "string" ? messageId : undefined;
}

async function buildAttachmentFromUrl(params: {
  url: string;
  mediaMaxMb: number;
}): Promise<AgentMailAttachment> {
  const core = getAgentMailRuntime();
  const fetched = await core.channel.media.fetchRemoteMedia({
    url: params.url,
  });
  const maxBytes = params.mediaMaxMb * 1024 * 1024;
  if (fetched.buffer.length > maxBytes) {
    throw new Error(`Attachment exceeds ${params.mediaMaxMb} MB limit`);
  }
  const filename = guessFilenameFromUrl(params.url, fetched.contentType);
  return {
    content: fetched.buffer.toString("base64"),
    filename,
    contentType: fetched.contentType,
  };
}

// Validates required string parameters and throws with descriptive errors
function validateStringParams(
  context: string,
  params: Record<string, unknown>
): void {
  const issues: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (typeof value !== "string") {
      issues.push(
        `${key}: expected string, got ${describePayloadShape(value)}`
      );
    }
  }
  if (issues.length > 0) {
    throw new Error(
      `AgentMail ${context} validation failed: ${issues.join("; ")}`
    );
  }
}

async function sendAgentMailMessage(params: {
  apiKey: string;
  inboxId: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments?: AgentMailAttachment[];
}): Promise<{ messageId?: string }> {
  validateStringParams("send", {
    inboxId: params.inboxId,
    to: params.to,
    subject: params.subject,
    text: params.text,
    html: params.html,
  });
  const client = getAgentMailClient(params.apiKey);
  const result = await client.inboxes.messages.send(params.inboxId, {
    to: params.to,
    subject: params.subject,
    text: params.text,
    html: params.html,
    attachments: params.attachments,
  });
  return { messageId: resolveMessageId(result) };
}

async function replyAgentMailMessage(params: {
  apiKey: string;
  inboxId: string;
  messageId: string;
  text: string;
  html: string;
  attachments?: AgentMailAttachment[];
}): Promise<{ messageId?: string }> {
  validateStringParams("reply", {
    inboxId: params.inboxId,
    messageId: params.messageId,
    text: params.text,
    html: params.html,
  });
  const client = getAgentMailClient(params.apiKey);
  const result = await client.inboxes.messages.reply(
    params.inboxId,
    params.messageId,
    {
      text: params.text,
      html: params.html,
      attachments: params.attachments,
    }
  );
  return { messageId: resolveMessageId(result) };
}

async function deliverAgentMail(params: {
  apiKey: string;
  inboxId: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  replyToId?: string | null;
  attachments?: AgentMailAttachment[];
}): Promise<{ messageId?: string }> {
  if (params.replyToId) {
    return replyAgentMailMessage({
      apiKey: params.apiKey,
      inboxId: params.inboxId,
      messageId: params.replyToId,
      text: params.text,
      html: params.html,
      attachments: params.attachments,
    });
  }
  return sendAgentMailMessage({
    apiKey: params.apiKey,
    inboxId: params.inboxId,
    to: params.to,
    subject: params.subject,
    text: params.text,
    html: params.html,
    attachments: params.attachments,
  });
}

function buildOutboundResult(messageId?: string): OutboundDeliveryResult {
  return {
    channel: "agentmail",
    messageId: messageId ?? "",
  };
}

export const agentMailOutboundAdapter: ChannelOutboundAdapter = {
  deliveryMode: "direct",
  sendText: async ({ to, text, accountId, cfg, replyToId }) => {
    const account = resolveAgentMailAccount({ cfg, accountId });
    if (!account.apiKey || !account.inboxId) {
      throw new Error("AgentMail apiKey and inboxId are required");
    }

    if (typeof to !== "string") {
      throw new Error(
        `AgentMail sendText: 'to' must be a string, got ${describePayloadShape(
          to
        )}`
      );
    }
    const target = normalizeEmailTarget(to);
    if (!target) {
      throw new Error("AgentMail target email is missing");
    }
    const safeText = normalizeOutboundText(text);
    const html = buildHtmlFromText(safeText);
    const subject = account.defaultSubject ?? DEFAULT_SUBJECT;

    const result = await deliverAgentMail({
      apiKey: account.apiKey,
      inboxId: account.inboxId,
      to: target,
      subject,
      text: safeText,
      html,
      replyToId: replyToId ?? undefined,
    });
    return buildOutboundResult(result.messageId);
  },
  sendMedia: async ({ to, text, mediaUrl, accountId, cfg, replyToId }) => {
    const account = resolveAgentMailAccount({ cfg, accountId });
    if (!account.apiKey || !account.inboxId) {
      throw new Error("AgentMail apiKey and inboxId are required");
    }

    if (typeof to !== "string") {
      throw new Error(
        `AgentMail sendMedia: 'to' must be a string, got ${describePayloadShape(
          to
        )}`
      );
    }
    const target = normalizeEmailTarget(to);
    if (!target) {
      throw new Error("AgentMail target email is missing");
    }
    if (!mediaUrl) {
      throw new Error("AgentMail mediaUrl is required");
    }
    const mediaMaxMb = account.mediaMaxMb ?? DEFAULT_MEDIA_MAX_MB;
    const attachment = await buildAttachmentFromUrl({
      url: mediaUrl,
      mediaMaxMb,
    });
    const safeText = normalizeOutboundText(text);
    const html = buildHtmlFromText(safeText);
    const subject = account.defaultSubject ?? DEFAULT_SUBJECT;

    const result = await deliverAgentMail({
      apiKey: account.apiKey,
      inboxId: account.inboxId,
      to: target,
      subject,
      text: safeText,
      html,
      replyToId: replyToId ?? undefined,
      attachments: [attachment],
    });
    return buildOutboundResult(result.messageId);
  },
};
