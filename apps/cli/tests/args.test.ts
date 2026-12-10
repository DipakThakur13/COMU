import { describe, it, expect } from "vitest";
import { parseArgs, UsageError } from "../src/args";

describe("comu's arguments", () => {
  it("reads a run with its options, in any order", () => {
    expect(parseArgs(["run", "--mode", "agent", "fix", "the", "test", "-m", "ollama:qwen3-coder", "--autonomy=auto", "--json"])).toEqual({
      command: "run",
      prompt: "fix the test",
      model: "ollama:qwen3-coder",
      mode: "AGENT",
      autonomy: "auto",
      cwd: undefined,
      json: true,
      requireVerified: false
    });
  });

  it("takes the model from COMU_MODEL, and leaves autonomy to the terminal by default", () => {
    const run = parseArgs(["run", "explain this"], { COMU_MODEL: "nvidia/x" }) as any;
    expect(run.model).toBe("nvidia/x");
    expect(run.mode).toBe("AUTO");
    expect(run.autonomy).toBeUndefined();
  });

  it("keeps everything after -- as the prompt", () => {
    expect((parseArgs(["run", "-m", "x", "--", "--mode", "is", "text"]) as any).prompt).toBe("--mode is text");
  });

  it("never accepts a key as an argument", () => {
    for (const flag of ["--api-key=sk-x", "--apikey", "--token", "--key"]) {
      expect(() => parseArgs(["run", flag, "hi"])).toThrow(/never passed as arguments/);
    }
  });

  it("says exactly what is wrong", () => {
    expect(() => parseArgs(["run", "--mode", "yolo", "x"])).toThrow(/--mode must be one of auto, agent, plan, ask, chat/);
    expect(() => parseArgs(["run", "--autonomy", "full", "x"])).toThrow(/--autonomy must be one of ask, auto, readonly/);
    expect(() => parseArgs(["run", "--model"])).toThrow(/--model needs a value/);
    expect(() => parseArgs(["run", "--model", "--json"])).toThrow(/--model needs a value/);
    expect(() => parseArgs(["run", "--verbose", "x"])).toThrow(/Unknown option --verbose for "comu run"/);
    expect(() => parseArgs(["deploy"])).toThrow(/Unknown command "deploy"/);
    expect(() => parseArgs(["run", "--max-steps", "0", "x"])).toThrow(/positive whole number/);
    expect((parseArgs(["run", "--max-time", "15m", "x"]) as any).maxTimeMs).toBe(900_000);
    expect((parseArgs(["run", "--max-time", "840", "x"]) as any).maxTimeMs).toBe(840_000);
    expect((parseArgs(["run", "--max-time", "1h", "x"]) as any).maxTimeMs).toBe(3_600_000);
    expect(() => parseArgs(["run", "--max-time", "30", "x"])).toThrow(/--max-time must be a length of time of a minute or more/);
    expect(() => parseArgs(["run", "--max-time", "soon", "x"])).toThrow(/--max-time must be a length of time/);
    expect(() => parseArgs(["run", "--map-tokens=-5", "x"])).toThrow(/--map-tokens must be a whole number from 0/);
    expect(() => parseArgs(["run", "--map-tokens", "lots", "x"])).toThrow(/--map-tokens must be a whole number from 0/);
    expect((parseArgs(["run", "--map-tokens", "0", "x"]) as any).mapTokens).toBe(0);
    expect(() => parseArgs(["run", "--sandbox", "strict", "x"])).toThrow(/--sandbox must be one of auto, required, off/);
    expect(parseArgs(["run", "--sandbox", "required", "--sandbox-network", "x"])).toMatchObject({ sandbox: "required", sandboxNetwork: true });
    expect(() => parseArgs(["undo", "now"])).toThrow(UsageError);
  });

  it("reads undo and models", () => {
    expect(parseArgs(["undo", "--dry-run", "--task", "task-1", "-y"])).toEqual({ command: "undo", taskId: "task-1", dryRun: true, yes: true, cwd: undefined, json: false });
    expect(parseArgs(["models", "--json"])).toEqual({ command: "models", json: true });
  });

  it("opens the full-screen session for comu alone in a terminal, with run's options", () => {
    expect(parseArgs([], {}, true)).toEqual({ command: "tui", model: undefined, mode: "AUTO", cwd: undefined });
    expect(parseArgs(["-m", "ollama:qwen3-coder", "--autonomy", "auto", "--sandbox-network"], {}, true)).toMatchObject({
      command: "tui",
      model: "ollama:qwen3-coder",
      autonomy: "auto",
      sandboxNetwork: true
    });
    expect(parseArgs(["tui", "--mode", "plan"], { COMU_MODEL: "gpt-4o" })).toMatchObject({ command: "tui", mode: "PLAN", model: "gpt-4o" });
    // Help and version still answer in a terminal; a prompt belongs in the session, or in run.
    expect(parseArgs(["--help"], {}, true)).toEqual({ command: "help", topic: undefined });
    expect(parseArgs(["--version"], {}, true)).toEqual({ command: "version" });
    expect(() => parseArgs(["tui", "fix", "it"])).toThrow(/takes no prompt/);
    expect(() => parseArgs(["tui", "--json"])).toThrow(/Unknown option --json/);
  });

  it("reads comu acp, which leaves the folder, mode and autonomy to the editor", () => {
    expect(parseArgs(["acp", "-m", "ollama:qwen3-coder", "--sandbox-network"], {}, true)).toEqual({ command: "acp", model: "ollama:qwen3-coder", sandboxNetwork: true });
    expect(parseArgs(["acp"], { COMU_MODEL: "gpt-4o" })).toEqual({ command: "acp", model: "gpt-4o" });
    expect(() => parseArgs(["acp", "--cwd", "x"])).toThrow(/Unknown option --cwd for "comu acp"/);
    expect(() => parseArgs(["acp", "fix it"])).toThrow(/takes no arguments/);
  });

  it("reads conversations: run --new or --session, and comu sessions", () => {
    expect(parseArgs(["run", "--new", "hi"])).toMatchObject({ command: "run", newConversation: true, prompt: "hi" });
    expect(parseArgs(["run", "--session", "session-1-ab", "hi"])).toMatchObject({ command: "run", sessionId: "session-1-ab" });
    expect(() => parseArgs(["run", "--new", "--session", "session-1-ab", "hi"])).toThrow(/choose one of them/);
    expect(parseArgs(["sessions"])).toEqual({ command: "sessions", action: "list", cwd: undefined, json: false });
    expect(parseArgs(["sessions", "resume", "session-1-ab", "--json"])).toMatchObject({ action: "resume", sessionId: "session-1-ab", json: true });
    expect(() => parseArgs(["sessions", "resume"])).toThrow(/needs the id/);
    expect(() => parseArgs(["sessions", "delete", "x"])).toThrow(/takes list, new, or resume/);
  });

  it("reads comu commands", () => {
    expect(parseArgs(["commands", "--json"])).toEqual({ command: "commands", cwd: undefined, json: true });
    expect(() => parseArgs(["commands", "review"])).toThrow(/takes no arguments/);
  });

  it("answers help and version", () => {
    expect(parseArgs([])).toEqual({ command: "help", topic: undefined });
    expect(parseArgs(["help", "run"])).toEqual({ command: "help", topic: "run" });
    expect(parseArgs(["--version"])).toEqual({ command: "version" });
  });
});
