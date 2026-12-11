import { describe, it, expect } from "vitest";
import { findShell } from "../src/shell.js";

const has = (...paths: string[]) => (p: string) => paths.includes(p);

describe("the shell command lines run in", () => {
  it("is Git Bash on Windows when it is installed, and cmd.exe when it is not", () => {
    const env = { ProgramFiles: "C:\\Program Files", PATH: "C:\\Windows\\System32;C:\\tools" };
    expect(findShell("win32", env, has("C:\\Program Files\\Git\\bin\\bash.exe"))).toEqual({ kind: "bash", executable: "C:\\Program Files\\Git\\bin\\bash.exe" });
    expect(findShell("win32", env, has("C:\\tools\\bash.exe"))).toEqual({ kind: "bash", executable: "C:\\tools\\bash.exe" });
    expect(findShell("win32", env, has())).toEqual({ kind: "cmd", executable: "cmd.exe" });
  });

  it("never takes WSL's bash.exe from System32 or WindowsApps", () => {
    const env = { PATH: "C:\\Windows\\System32;C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps" };
    const wsl = has("C:\\Windows\\System32\\bash.exe", "C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\bash.exe");
    expect(findShell("win32", env, wsl).kind).toBe("cmd");
  });

  it("takes COMU_SHELL first, then bash on PATH, then sh", () => {
    expect(findShell("win32", { COMU_SHELL: "D:\\git\\bin\\bash.exe" }, has("D:\\git\\bin\\bash.exe")).executable).toBe("D:\\git\\bin\\bash.exe");
    expect(findShell("linux", { PATH: "/usr/bin:/bin" }, has("/bin/bash"))).toEqual({ kind: "bash", executable: "bash" });
    expect(findShell("linux", { PATH: "/usr/bin" }, has())).toEqual({ kind: "sh", executable: "sh" });
  });
});
