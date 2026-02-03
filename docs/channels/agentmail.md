---
summary: "AgentMail email channel support, setup, and configuration"
read_when:
  - Working on AgentMail channel features
title: "Email (AgentMail)"
---

# Email (AgentMail)

AgentMail lets OpenClaw treat email as a first-class channel. The plugin uses AgentMail
webhooks for inbound mail and the AgentMail SDK for outbound delivery.

Status: supported via plugin (`agentmail`).

## Plugin required

Install via CLI (npm registry):

```bash
openclaw plugins install @openclaw/agentmail
```

Local checkout (when running from a git repo):

```bash
openclaw plugins install ./extensions/agentmail
```

Details: [Plugins](/plugin)

## Setup

1. Create an AgentMail API key.
2. Create or pick an AgentMail inbox. You will need the inbox id (email address).
3. Create a webhook in AgentMail that points at your OpenClaw gateway URL.
4. Choose a webhook secret and set it in config.
5. Restart the gateway after updating config.

### Webhook notes

- Configure the webhook URL to match your `webhookPath` (or the path from `webhookUrl`).
- The plugin verifies the `x-agentmail-signature` header using your `webhookSecret`.
- Subscribe to `message.received` events.

## Configuration

Minimal config:

```json5
{
  channels: {
    agentmail: {
      enabled: true,
      apiKey: "am_live_***",
      inboxId: "agent@agentmail.to",
      webhookPath: "/webhooks/agentmail",
      webhookSecret: "replace-with-strong-secret",
      dmPolicy: "pairing",
      allowFrom: ["you@example.com"],
    },
  },
}
```

Multi-account example:

```json5
{
  channels: {
    agentmail: {
      accounts: {
        support: {
          apiKey: "am_live_support_***",
          inboxId: "support@agentmail.to",
          webhookPath: "/webhooks/agentmail/support",
          webhookSecret: "replace-with-strong-secret",
        },
        sales: {
          apiKey: "am_live_sales_***",
          inboxId: "sales@agentmail.to",
          webhookPath: "/webhooks/agentmail/sales",
          webhookSecret: "replace-with-strong-secret",
        },
      },
      defaultAccount: "support",
    },
  },
}
```

### Config reference (per account)

- `apiKey` (string, required): AgentMail API key.
- `inboxId` (string, required): AgentMail inbox id (email address).
- `webhookPath` (string, required for inbound): HTTP path for inbound webhooks.
- `webhookUrl` (string, optional): Full URL; path is derived if `webhookPath` is omitted.
- `webhookSecret` (string, required): Shared secret used to verify `x-agentmail-signature`.
- `dmPolicy` (string): `pairing` (default), `allowlist`, `open`, `disabled`.
- `allowFrom` (array): allowlist of sender email addresses.
- `mediaMaxMb` (number): max attachment size (default 10 MB).
- `defaultSubject` (string): subject for outbound messages that are not replies.

## Routing model

- Replies always go back to email.
- Each sender email address maps to a direct-message session.

## Access control (DMs)

- Default: `dmPolicy = "pairing"` with pairing codes.
- Approve via:
  - `openclaw pairing list agentmail`
  - `openclaw pairing approve agentmail <CODE>`
- Public DMs: `dmPolicy = "open"` plus `allowFrom = ["*"]`.

## Capabilities

| Feature         | Status                   |
| --------------- | ------------------------ |
| Direct messages | ✅                       |
| Threads         | ✅ (reply-by-message-id) |
| Media           | ✅ (attachments)         |
| Reactions       | ❌                       |
| Polls           | ❌                       |
