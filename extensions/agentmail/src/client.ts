import { AgentMailClient } from "agentmail";

const clients = new Map<string, AgentMailClient>();

export function getAgentMailClient(apiKey: string): AgentMailClient {
  const trimmed = apiKey.trim();
  const cached = clients.get(trimmed);
  if (cached) {
    return cached;
  }
  const client = new AgentMailClient({ apiKey: trimmed });
  clients.set(trimmed, client);
  return client;
}
