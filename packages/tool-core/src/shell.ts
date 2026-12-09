import { existsSync } from "fs";
import { join, delimiter } from "path";

/** How a shell line is started here: bash where there is one, sh otherwise, cmd on Windows. */
export function shellInvocation(line: string, platform: NodeJS.Platform = process.platform): { executable: string; args: string[] } {
  if (platform === "win32") return { executable: "cmd.exe", args: ["/d", "/s", "/c", line] };
  return { executable: hasBash() ? "bash" : "sh", args: ["-c", line] };
}

let bashKnown: boolean | undefined;
function hasBash(): boolean {
  if (bashKnown === undefined) {
    const dirs = String(process.env.PATH ?? "").split(delimiter);
    bashKnown = dirs.some(d => d && existsSync(join(d, "bash")));
  }
  return bashKnown;
}
