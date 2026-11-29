import type { CliDeps } from "../run.js";
import { AcpAgent, type AcpOptions } from "./agent.js";
import { JsonRpcPeer, LineSplitter } from "./jsonrpc.js";

/**
 * An ACP connection: lines in, lines out. `write` receives whole JSON-RPC messages, one per line;
 * `receive` takes the other side's bytes however they are chunked; `end` is the other side gone.
 */
export function connectAcp(options: AcpOptions, deps: CliDeps, write: (line: string) => void, log: (message: string) => void = () => {}) {
  let peer: JsonRpcPeer | undefined;
  const agent = new AcpAgent(options, deps, () => peer!);
  peer = new JsonRpcPeer(write, { request: (method, params) => agent.request(method, params), notification: (method, params) => agent.notification(method, params) }, log);
  const lines = new LineSplitter(line => peer!.receive(line));
  return {
    receive: (chunk: string) => lines.push(chunk),
    end: async () => {
      lines.end();
      peer!.close("The editor closed the connection.");
      await agent.close();
    }
  };
}

/**
 * `comu acp`: an editor starts it and speaks ACP on its stdin and stdout. Stdout carries protocol
 * messages and nothing else; anything to say about COMU itself goes to stderr, and only with
 * COMU_DEBUG set. Runs until the editor closes stdin.
 */
export function runAcp(options: AcpOptions, deps: CliDeps): Promise<number> {
  const out = process.stdout.write.bind(process.stdout);
  const debug = deps.env.COMU_DEBUG ? (message: string) => void process.stderr.write(`comu acp: ${message}\n`) : () => {};
  const connection = connectAcp(options, deps, line => void out(line), debug);
  return new Promise(resolve => {
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", chunk => connection.receive(String(chunk)));
    process.stdin.on("end", () => void connection.end().then(() => resolve(0)));
    process.stdin.resume();
  });
}
