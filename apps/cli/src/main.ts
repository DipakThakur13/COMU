import * as readline from "node:readline";
import { HELP, parseArgs, UsageError } from "./args.js";
import { Paint, useColor } from "./render.js";
import { CliDeps, EXIT, commandsCommand, mcpCommand, modelsCommand, runCommand, sessionsCommand, undoCommand } from "./run.js";
import { processTerminal, TuiApp } from "./tui/app.js";
import { runAcp } from "./acp/stdio.js";

declare const __COMU_VERSION__: string | undefined;
const VERSION = typeof __COMU_VERSION__ === "string" ? __COMU_VERSION__ : "0.4.0";

async function readStdin(): Promise<string | undefined> {
  if (process.stdin.isTTY) return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

// `comu run ... | head` closes the pipe early. That is the reader being done, not an error.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit(EXIT.ok);
    throw error;
  });
}

async function main(): Promise<number> {
  const interactive = !!process.stdout.isTTY && !!process.stdin.isTTY;
  const paint = new Paint(useColor(!!process.stdout.isTTY, process.env));
  const sink = { out: (t: string) => void process.stdout.write(t), err: (t: string) => void process.stderr.write(t) };

  let command;
  try {
    command = parseArgs(process.argv.slice(2), process.env, interactive);
  } catch (e) {
    if (e instanceof UsageError) {
      sink.err(`${paint.red("comu:")} ${e.message}\n`);
      return EXIT.usage;
    }
    throw e;
  }

  if (command.command === "help") {
    sink.out(`${HELP[command.topic ?? ""] ?? HELP[""]}\n`);
    return EXIT.ok;
  }
  if (command.command === "version") {
    sink.out(`comu ${VERSION}\n`);
    return EXIT.ok;
  }

  const deps: CliDeps = {
    sink,
    paint,
    interactive,
    env: process.env,
    cwd: process.cwd(),
    stdinText: readStdin,
    ask: question =>
      new Promise(resolve => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        rl.question(question, answer => {
          rl.close();
          resolve(answer);
        });
      }),
    onInterrupt: handler => {
      process.on("SIGINT", handler);
      return () => process.off("SIGINT", handler);
    }
  };

  // The runtime logs every event to the console for the extension's output channel. Here stdout is
  // the person's (or the script's), so the runtime's own logging is kept out of it.
  console.log = () => {};
  console.info = () => {};
  if (!process.env.COMU_DEBUG) console.error = () => {};

  switch (command.command) {
    case "run":
      return runCommand(command, deps);
    case "undo":
      return undoCommand(command, deps);
    case "models":
      return modelsCommand(command, deps);
    case "mcp":
      return mcpCommand(command, deps);
    case "sessions":
      return sessionsCommand(command, deps);
    case "commands":
      return commandsCommand(command, deps);
    case "acp": {
      const { command: _, ...options } = command;
      // Stdout is the protocol's: no prompt may ever be asked or printed there.
      return runAcp({ ...options, version: VERSION }, { ...deps, interactive: false });
    }
    case "tui": {
      if (!interactive) {
        sink.err(`${paint.red("comu:")} the full-screen session needs a terminal. Use "comu run <prompt>" in scripts.\n`);
        return EXIT.usage;
      }
      const { command: _, ...options } = command;
      return new TuiApp(options, deps, processTerminal(), paint).run();
    }
  }
}

/**
 * Node's fetch ignores HTTPS_PROXY unless NODE_USE_ENV_PROXY is set when the process starts, so
 * behind a proxy every model request failed with "fetch failed". Where a proxy is configured and
 * Node can honour one (22.21+, 24.5+), comu starts itself again once with the switch on.
 */
function needsProxyRestart(env: NodeJS.ProcessEnv, version = process.versions.node): boolean {
  if (env.NODE_USE_ENV_PROXY || env.COMU_PROXY_REEXEC) return false;
  if (!["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"].some(n => !!env[n])) return false;
  const [major, minor] = version.split(".").map(Number);
  return (major === 22 && minor >= 21) || (major === 24 && minor >= 5) || major >= 25;
}

async function restartWithProxy(): Promise<number> {
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, process.argv.slice(1), {
    stdio: "inherit",
    env: { ...process.env, NODE_USE_ENV_PROXY: "1", COMU_PROXY_REEXEC: "1" }
  });
  // The terminal sends Ctrl+C to both processes; the child decides what it means.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => child.kill(signal));
  return new Promise(resolve => child.on("exit", (code, signal) => resolve(code ?? (signal ? EXIT.interrupted : EXIT.failed))));
}

(needsProxyRestart(process.env) ? restartWithProxy() : main()).then(
  code => process.exit(code),
  error => {
    process.stderr.write(`comu: ${error?.message || error}\n`);
    process.exit(EXIT.failed);
  }
);
