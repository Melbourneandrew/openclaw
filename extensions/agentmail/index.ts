import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import { emptyPluginConfigSchema } from "openclaw/plugin-sdk";
import { agentMailDock, agentMailPlugin } from "./src/channel.js";
import { handleAgentMailWebhookRequest } from "./src/monitor.js";
import { setAgentMailRuntime } from "./src/runtime.js";

const plugin = {
  id: "agentmail",
  name: "AgentMail",
  description: "AgentMail email channel plugin",
  configSchema: emptyPluginConfigSchema(),
  register(api: OpenClawPluginApi) {
    setAgentMailRuntime(api.runtime);
    api.registerChannel({ plugin: agentMailPlugin, dock: agentMailDock });
    api.registerHttpHandler(handleAgentMailWebhookRequest);
  },
};

export default plugin;
