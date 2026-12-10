// How each agent is started for one task, and what can be read from its output.
//
// Every agent gets the same prompt, the same model and an isolated HOME. Keys are never passed:
// the evaluation environment's proxy adds them, so each agent is given a placeholder where it
// insists on one. Other agents are installed by evals/install-agents.sh into evals/.agents/.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const NVIDIA_BASE = "https://integrate.api.nvidia.com/v1";
const PLACEHOLDER_KEY = "proxy-injected";

/**
 * Why a run ended early, if it did, and whether the provider is to blame (a rate limit or an
 * outage) rather than the agent. A run the provider cut short says nothing about the agent, so the
 * report marks it and it can be run again.
 */
function errorOf(error) {
  if (!error) return {};
  return { error: String(error).slice(0, 300), providerError: /\b(408|429|5\d\d)\b|PROVIDER_ERROR|Too Many Requests|timed out|model error 0\b/i.test(String(error)) };
}

function jsonLines(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      // not an event
    }
  }
  return out;
}

export const AGENTS = {
  comu: {
    command({ task, ws, model, repo, timeoutSeconds }) {
      // COMU is told the harness's deadline, less a minute, so it can tell the model to finish before
      // the process is stopped (see timeNote in agent-core). The reference loop has no such budget.
      const budget = timeoutSeconds && timeoutSeconds > 180 ? ["--max-time", String(timeoutSeconds - 60)] : [];
      return {
        cmd: process.execPath,
        args: [join(repo, "apps/cli/dist/comu.js"), "run", task.prompt, "-m", model, "--autonomy", "auto", "--json", "--cwd", ws, "--new", "--no-mcp", ...budget],
        env: { NVIDIA_API_KEY: PLACEHOLDER_KEY, NO_COLOR: "1", NODE_USE_ENV_PROXY: "1" }
      };
    },
    metrics({ stdout }) {
      const events = jsonLines(stdout);
      const result = events.find(e => e.type === "comu.result");
      let tokens = 0;
      for (const e of events) if (e.type === "model_request.succeeded") tokens += e.usage?.totalTokens ?? 0;
      return {
        toolCalls: events.filter(e => e.type === "tool.started").length,
        modelCalls: events.filter(e => e.type === "model_request.started").length,
        tokens,
        status: result?.status ?? "no result",
        ...errorOf(typeof result?.error === "string" ? result.error : (result?.error?.code ?? result?.error?.message))
      };
    }
  },

  /** The minimal OpenCode/Codex-style loop in evals/reference-agent.mjs: the harness to beat. */
  reference: {
    command({ task, ws, model, repo }) {
      return {
        cmd: process.execPath,
        args: [join(repo, "evals/reference-agent.mjs"), "--model", model, "--cwd", ws, task.prompt],
        env: { NVIDIA_API_KEY: PLACEHOLDER_KEY, NODE_USE_ENV_PROXY: "1" }
      };
    },
    metrics({ stdout, stderr }) {
      const result = jsonLines(stdout).find(e => e.type === "result");
      const failure = /model error [^\n]*/.exec(stderr ?? "")?.[0];
      return { toolCalls: result?.toolCalls, tokens: result?.tokens, status: result ? "completed" : "no result", ...errorOf(failure) };
    }
  },

  opencode: {
    command({ task, model, home, repo }) {
      const config = join(home, "opencode.json");
      writeFileSync(
        config,
        JSON.stringify({
          $schema: "https://opencode.ai/config.json",
          provider: {
            nvidia: {
              npm: "@ai-sdk/openai-compatible",
              name: "NVIDIA",
              options: { baseURL: NVIDIA_BASE, apiKey: PLACEHOLDER_KEY },
              models: { [model]: { name: model } }
            }
          },
          permission: { edit: "allow", bash: "allow", webfetch: "deny" },
          autoupdate: false,
          share: "disabled"
        })
      );
      return {
        cmd: join(repo, "evals/.agents/node_modules/.bin/opencode"),
        args: ["run", "--model", `nvidia/${model}`, "--format", "json", task.prompt],
        env: { OPENCODE_CONFIG: config, OPENCODE_DISABLE_AUTOUPDATE: "1", NO_COLOR: "1" }
      };
    },
    metrics({ stdout }) {
      const events = jsonLines(stdout);
      let tokens = 0;
      let toolCalls = 0;
      for (const e of events) {
        if (e.type === "tool_use" || e.part?.type === "tool") toolCalls++;
        const t = e.part?.tokens ?? e.tokens;
        if (t && typeof t.input === "number") tokens += (t.input ?? 0) + (t.output ?? 0);
      }
      return { toolCalls: events.length ? toolCalls : undefined, tokens: tokens || undefined };
    }
  },

  codex: {
    command({ task, ws, model, home, repo }) {
      const codexHome = join(home, ".codex");
      mkdirSync(codexHome, { recursive: true });
      writeFileSync(
        join(codexHome, "config.toml"),
        [
          `model = "${model}"`,
          `model_provider = "nvidia"`,
          `approval_policy = "never"`,
          `[model_providers.nvidia]`,
          `name = "NVIDIA"`,
          `base_url = "${NVIDIA_BASE}"`,
          `env_key = "NVIDIA_API_KEY"`,
          `wire_api = "chat"`,
          ""
        ].join("\n")
      );
      return {
        cmd: join(repo, "evals/.agents/node_modules/.bin/codex"),
        args: ["exec", "--json", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", "-C", ws, task.prompt],
        env: { CODEX_HOME: codexHome, NVIDIA_API_KEY: PLACEHOLDER_KEY, NO_COLOR: "1" }
      };
    },
    metrics({ stdout }) {
      const events = jsonLines(stdout);
      let tokens = 0;
      for (const e of events) {
        const u = e.usage ?? e.msg?.info?.total_token_usage;
        if (u && typeof u.input_tokens === "number") tokens = Math.max(tokens, (u.input_tokens ?? 0) + (u.output_tokens ?? 0));
      }
      const toolCalls = events.filter(e => /command|patch|tool/.test(String(e.item?.type ?? e.msg?.type ?? "")) && /started|begin/.test(String(e.type ?? e.msg?.type ?? ""))).length;
      return { toolCalls: events.length ? toolCalls : undefined, tokens: tokens || undefined };
    }
  }
};
