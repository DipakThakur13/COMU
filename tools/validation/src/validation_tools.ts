import { AgentTool, ToolCapability, ToolContext, throwIfAborted } from "@comu/tool-core";
import { CommandPolicy, ProcessManager, OutputSanitizer } from '@comu/terminal';
import { ValidationResult, ValidationContext } from './types';
import { CommandResolver } from './command_resolver';

class BaseValidationTool implements AgentTool<any, ValidationResult> {
  name: string;
  description: string;
  capabilities: ToolCapability[] = ["execute"];
  inputSchema = { type: "object", properties: {} };
  private target: "test" | "build" | "lint" | "typecheck";
  
  private processManager = new ProcessManager();
  private policy = new CommandPolicy();

  constructor(name: string, description: string, target: "test" | "build" | "lint" | "typecheck") {
    this.name = name;
    this.description = description;
    this.target = target;
  }

  async execute(args: any, context: ToolContext): Promise<ValidationResult> {
    throwIfAborted(context.abortSignal, this.name);
    const cwd = context.workspace.rootPath;
    const vContext: ValidationContext = { cwd, target: this.target };

    const plan = CommandResolver.resolve(vContext);
    
    if (!plan) {
      return {
        validatorId: this.name,
        name: this.target,
        status: "UNAVAILABLE",
        exitCode: null,
        stdout: "",
        stderr: "",
        durationMs: 0,
        outputTruncated: false
      };
    }

    const decision = this.policy.evaluate(plan);
    if (decision.decision !== "ALLOW") {
       throw new Error(`COMMAND_DENIED: Validation command denied by policy. Reason: ${decision.reason}`);
    }

    // The project's own scripts are arbitrary code: they run in the task's sandbox, and do not run
    // at all when the task requires a sandbox this machine does not have.
    if (context.sandbox?.kind === "refuse") {
      return {
        validatorId: this.name,
        name: this.target,
        status: "UNAVAILABLE",
        exitCode: null,
        stdout: "",
        stderr: `Not run: ${context.sandbox.reason}`,
        durationMs: 0,
        outputTruncated: false
      };
    }

    const result = await this.processManager.start(plan, {
      timeoutMs: context.limits.maxCommandTimeoutMs || 60000,
      maxStdoutBytes: context.limits.maxStdoutBytes || 512 * 1024,
      maxStderrBytes: context.limits.maxStderrBytes || 512 * 1024,
      maxCombinedOutputBytes: context.limits.maxCombinedOutputBytes || 1024 * 1024,
      abortSignal: context.abortSignal,
      sandbox: context.sandbox
    });

    const sanitized = OutputSanitizer.sanitizeResult(result);

    let status: ValidationResult["status"] = "PASS";
    if (sanitized.cancelled) status = "CANCELLED";
    else if (sanitized.timedOut) status = "TIMEOUT";
    else if (sanitized.exitCode !== 0) status = "FAIL";

    // A test runner that found no tests ran nothing: that is a check that could not run, not a
    // failed one. Pytest exits 5 for it; handed back as a failure, the model spent its repair
    // rounds trying to make tests appear in a project that has none (py-perf, three runs).
    if (status === "FAIL" && this.target === "test" && foundNoTests(sanitized.exitCode, `${sanitized.stdout}\n${sanitized.stderr}`)) {
      return {
        validatorId: this.name,
        name: this.target,
        status: "UNAVAILABLE",
        exitCode: sanitized.exitCode,
        stdout: sanitized.stdout,
        stderr: "The test command ran but found no tests in this project.",
        durationMs: sanitized.durationMs,
        outputTruncated: false
      };
    }

    return {
      validatorId: this.name,
      name: this.target,
      status,
      exitCode: sanitized.exitCode,
      stdout: sanitized.stdout,
      stderr: sanitized.stderr,
      durationMs: sanitized.durationMs,
      outputTruncated: sanitized.combinedOutputTruncated || sanitized.stdoutTruncated || sanitized.stderrTruncated
    };
  }

  private createResult(code: number | null, status: ValidationResult["status"], durationMs: number, outputTruncated: boolean): ValidationResult {
    return {
      validatorId: this.name,
      name: this.target,
      status,
      exitCode: code,
      stdout: "",
      stderr: "",
      durationMs,
      outputTruncated
    };
  }
}

/**
 * Whether a test command's failure was finding no tests at all: pytest's exit code 5, unittest's
 * "NO TESTS RAN", Jest's "No tests found", Vitest's "No test files found", and node --test's zero
 * count. A run that found tests and failed some is never this.
 */
export function foundNoTests(exitCode: number | null, output: string): boolean {
  if (/^\s*#\s*fail\s+[1-9]/m.test(output) || /\b[1-9]\d*\s+(failed|errors?)\b/i.test(output)) return false;
  if (exitCode === 5 && /\bno tests ran\b|\bcollected 0 items\b/i.test(output)) return true;
  return /\bNO TESTS RAN\b|^Ran 0 tests\b|\bNo tests found\b|\bNo test files found\b|^\s*#\s*tests\s+0\s*$/m.test(output);
}

export class RunTestsTool extends BaseValidationTool {
  constructor() {
    super("run_tests", "Run the project's test suite and return structured validation results.", "test");
  }
}

export class RunBuildTool extends BaseValidationTool {
  constructor() {
    super("run_build", "Run the project's build process.", "build");
  }
}

export class RunLinterTool extends BaseValidationTool {
  constructor() {
    super("run_linter", "Run the project's linter.", "lint");
  }
}

export class RunTypecheckTool extends BaseValidationTool {
  constructor() {
    super("run_typecheck", "Run the project's typechecker (e.g. tsc).", "typecheck");
  }
}
