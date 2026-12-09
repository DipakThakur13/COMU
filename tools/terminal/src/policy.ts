import { posix, resolve as resolvePath, relative as relativePath, isAbsolute as isAbsolutePath } from 'path';
import { CommandPlan, CommandDecision, CommandCategory } from './command_plan';

export interface ShellPolicyOptions {
  /** Run outside the sandbox (asked of a person): network commands are then allowed. */
  outsideSandbox?: boolean;
  /** The workspace root, so rm can be given an absolute path inside it. */
  workspaceRoot?: string;
  /** The sandbox gives the task a /tmp of its own, removed when the task ends: rm may clean it. */
  privateTmp?: boolean;
}

export class CommandPolicy {
  /**
   * `npx` is `npm exec`, which `npm` already allows; refusing the short form only cost turns.
   * `python3` and `py` are what Python is called on most Linux machines and on Windows.
   */
  private static readonly SAFE_EXECUTABLES = new Set([
    'node', 'npm', 'npx', 'pnpm', 'yarn',
    'tsc', 'eslint', 'prettier', 'jest', 'mocha', 'vitest',
    'python', 'python3', 'py', 'pytest',
    'go',
    'cargo', 'rustc',
    'java', 'javac', 'mvn', 'gradle',
    'git'
  ]);

  /**
   * Git subcommands that only read. Safe for any caller, including a model-originated terminal
   * call, because none of them changes the repository or the working tree.
   */
  private static readonly GIT_READONLY = new Set([
    'status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'ls-tree', 'cat-file',
    'describe', 'blame', 'shortlog', 'symbolic-ref', 'merge-base', 'name-rev', 'var'
  ]);

  /**
   * Git subcommands that change the repository. Allowed only for the governed git tools, which
   * apply their own staging restrictions, commit-message validation and human approval. The
   * terminal tool cannot reach these, so a model cannot commit or push by shelling out and
   * side-stepping the approval gate.
   */
  private static readonly GIT_GOVERNED = new Set([
    'add', 'commit', 'push', 'checkout', 'switch', 'branch', 'restore', 'stash'
  ]);

  /**
   * Never allowed, from any source. Each destroys work or rewrites history, and none is something
   * COMU needs in order to do its job.
   */
  private static readonly GIT_FORBIDDEN_SUBCOMMANDS = new Set([
    'rebase', 'filter-branch', 'filter-repo', 'reflog', 'gc', 'prune', 'update-ref',
    'replace', 'fsck', 'am', 'cherry-pick', 'revert', 'merge', 'pull', 'clone', 'init',
    'submodule', 'worktree', 'daemon', 'credential', 'config'
  ]);

  private static readonly DESTRUCTIVE_EXECUTABLES = new Set([
    'rm', 'rmdir', 'del', 'format', 'mkfs', 'dd', 'shutdown', 'reboot'
  ]);

  private static readonly NETWORK_EXECUTABLES = new Set([
    'curl', 'wget', 'ssh', 'scp', 'ftp', 'sftp', 'nc', 'ping', 'telnet'
  ]);

  /**
   * `%` and `^` are included because a Windows batch shim still has to be started through cmd.exe,
   * which performs `%VAR%` expansion and treats `^` as an escape. Neither appears in a normal
   * development command, so rejecting them costs nothing and closes the gap the old
   * `shell: true` spawn left open.
   */
  private static readonly SHELL_INJECTION_CHARS = /([;&|><$`%^]|\$\()/;

  /**
   * A shell command line, as the model writes one (`npm test 2>&1 | tail -20`, `cd src && ls`).
   *
   * Not a security boundary: the task's sandbox (and, when asking is on, a person) is. This keeps
   * the rules that do not depend on one: git changes go through the governed git tools, nothing
   * escalates privileges, wipes a disk, deletes outside the workspace, reaches the network without
   * a person's say-so, or publishes a package. Each simple command in the line (split on `;`, `&&`,
   * `||`, `|`, newlines and command substitutions, outside quotes) is judged on its own.
   */
  public evaluateShell(command: string, options: ShellPolicyOptions = {}): CommandDecision {
    const text = String(command ?? "").trim();
    if (!text) return { decision: "DENY", category: "UNKNOWN", reason: "The command is empty." };
    for (const words of CommandPolicy.simpleCommands(text)) {
      // Skip variable assignments in front of the command (`CI=1 npm test`) and `env`/`exec`/`time`.
      let i = 0;
      while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || ['env', 'exec', 'time', 'nohup', 'command'].includes(words[i]))) i++;
      const exe = (words[i] ?? '').split(/[/\\]/).pop()?.toLowerCase() ?? '';
      const args = words.slice(i + 1);
      if (!exe) continue;
      if (['sudo', 'su', 'doas', 'pkexec', 'chown'].includes(exe)) {
        return { decision: "DENY", category: "RESTRICTED", reason: `${exe} is not run: COMU never changes privileges or ownership.` };
      }
      if (['mkfs', 'dd', 'shutdown', 'reboot', 'halt', 'poweroff', 'format', 'diskpart'].includes(exe) || exe.startsWith('mkfs.')) {
        return { decision: "DENY", category: "DESTRUCTIVE", reason: `Executable '${exe}' is categorized as destructive.` };
      }
      if (exe === 'rm' || exe === 'rmdir') {
        const outside = args.find(a => !a.startsWith('-') && !CommandPolicy.removable(a, options));
        if (outside) {
          const where = options.privateTmp ? "inside the workspace or the task's own /tmp" : "inside the workspace";
          return { decision: "DENY", category: "DESTRUCTIVE", reason: `rm is allowed only on paths ${where} (never the workspace itself); '${outside}' is not one.` };
        }
      }
      if (CommandPolicy.NETWORK_EXECUTABLES.has(exe) && !options.outsideSandbox) {
        return { decision: "DENY", category: "NETWORK", reason: `'${exe}' reaches the network, which commands do not have. If the task really needs it, run it with outsideSandbox: true; the user is asked.` };
      }
      if ((exe === 'npm' || exe === 'pnpm' || exe === 'yarn') && args.includes('publish')) {
        return { decision: "DENY", category: "NETWORK", reason: "Package publishing is restricted." };
      }
      if (exe === 'git') {
        const git = this.evaluateGit({ executable: 'git', args, cwd: '.', source: "AGENT" });
        if (git.decision !== "ALLOW") return git;
      }
    }
    return { decision: "ALLOW", category: "SAFE_DEVELOPMENT", reason: "Shell command within the task's confinement." };
  }

  /**
   * Whether rm may be given this path: one relative to the workspace that stays in it, an absolute
   * one inside it (models often write the full path they were shown), or, when the sandbox gives
   * the task a /tmp of its own, a path in that. Never the workspace or /tmp themselves, a glob of
   * either, the home folder, or a path that climbs out with `..`.
   */
  private static removable(arg: string, options: ShellPolicyOptions): boolean {
    if (/^(~|\$HOME|\$\{HOME\})/.test(arg) || arg === '*' || arg === './*') return false;
    if (options.privateTmp && arg.startsWith('/tmp/')) return posix.normalize(arg).startsWith('/tmp/');
    if (!options.workspaceRoot) {
      // Without the root to resolve against: relative paths that do not climb out, as before.
      return !/^([/\\]|[A-Za-z]:)/.test(arg) && !arg.split(/[/\\]/).includes('..') && arg !== '.' && arg !== './';
    }
    const root = resolvePath(options.workspaceRoot);
    const rel = relativePath(root, resolvePath(root, arg));
    return rel !== '' && !rel.startsWith('..') && !isAbsolutePath(rel);
  }

  /** The simple commands in a shell line: words, split on operators outside quotes. Approximate by design. */
  static simpleCommands(line: string): string[][] {
    const out: string[][] = [];
    let words: string[] = [];
    let word = '';
    let quote: '"' | "'" | undefined;
    const endWord = () => {
      if (word) words.push(word);
      word = '';
    };
    const endCommand = () => {
      endWord();
      if (words.length) out.push(words);
      words = [];
    };
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (quote) {
        if (c === quote) quote = undefined;
        else word += c;
        continue;
      }
      if (c === '"' || c === "'") quote = c;
      else if (c === '\\' && i + 1 < line.length) word += line[++i];
      else if (c === ' ' || c === '\t') endWord();
      else if (c === ';' || c === '\n' || c === '|' || c === '&' || c === '`' || c === '(' || c === ')') endCommand();
      else if (c === '$' && line[i + 1] === '(') {
        endCommand();
        i++;
      } else word += c;
    }
    endCommand();
    return out;
  }

  public evaluate(plan: CommandPlan): CommandDecision {
    // 1. Defend against shell injection in executable or args
    if (this.hasShellInjection(plan.executable) || plan.args.some(arg => this.hasShellInjection(arg))) {
      return {
        decision: "DENY",
        category: "RESTRICTED",
        reason: "Command contains shell injection or unapproved shell operators."
      };
    }

    const execBaseWithExt = plan.executable.split(/[/\\]/).pop()?.toLowerCase() || '';
    const execBase = execBaseWithExt.split('.')[0];

    // 2. Protect against inline interpreters
    if (this.isInlineInterpreter(execBase, plan.args)) {
      return {
        decision: "DENY",
        category: "RESTRICTED",
        reason: "Inline interpreter execution (e.g., node -e, python -c) is restricted."
      };
    }

    // 3. Destructive commands
    if (CommandPolicy.DESTRUCTIVE_EXECUTABLES.has(execBase)) {
      return {
        decision: "DENY",
        category: "DESTRUCTIVE",
        reason: `Executable '${execBase}' is categorized as destructive.`
      };
    }

    // 4. Network commands
    if (CommandPolicy.NETWORK_EXECUTABLES.has(execBase)) {
      return {
        decision: "DENY",
        category: "NETWORK",
        reason: `Executable '${execBase}' is categorized as network-capable.`
      };
    }

    // 5. Git is allowed by subcommand, not wholesale.
    if (execBase === 'git') {
      return this.evaluateGit(plan);
    }

    // 6. Safe Development commands
    if (CommandPolicy.SAFE_EXECUTABLES.has(execBase)) {
      // Further checks e.g. for npm publish
      if ((execBase === 'npm' || execBase === 'pnpm' || execBase === 'yarn') && plan.args.includes('publish')) {
        return {
          decision: "DENY",
          category: "NETWORK",
          reason: "Package publishing is restricted."
        };
      }
      return {
        decision: "ALLOW",
        category: "SAFE_DEVELOPMENT",
        reason: "Command is an approved development tool."
      };
    }

    // UNKNOWN
    const instead = CommandPolicy.INSTEAD[execBase];
    return {
      decision: "DENY",
      category: "UNKNOWN",
      reason:
        `Executable '${execBase}' is not on the allowed development tools list.` +
        (instead ? ` ${instead}` : ` Commands allowed: ${[...CommandPolicy.SAFE_EXECUTABLES].join(", ")}, and git for reading.`)
    };
  }

  /**
   * What to do instead of a shell utility COMU does not run. A model that reaches for `mkdir` is
   * usually setting up files, which the file tools do directly; told only "not allowed", it tried
   * `python -c "os.makedirs(...)"` next, and lost two more turns.
   */
  private static readonly INSTEAD: Record<string, string> = {
    mkdir: "write_file and create_file create any missing folders, so write each file at its full path; no folder needs making first.",
    md: "write_file and create_file create any missing folders, so write each file at its full path; no folder needs making first.",
    touch: "create_file makes a new file, empty or with content.",
    ls: "list_directory, get_workspace_tree and find_files show what is in the workspace.",
    dir: "list_directory, get_workspace_tree and find_files show what is in the workspace.",
    tree: "get_workspace_tree shows the workspace's folders and files.",
    find: "find_files finds files by name pattern; search_text searches their contents.",
    cat: "read_file reads a file, or part of one with a line range.",
    type: "read_file reads a file, or part of one with a line range.",
    head: "read_file reads part of a file with a line range.",
    tail: "read_file reads part of a file with a line range.",
    grep: "search_text searches file contents.",
    rg: "search_text searches file contents.",
    findstr: "search_text searches file contents.",
    echo: "write_file writes text to a file.",
    sed: "edit_file changes text in a file.",
    awk: "edit_file changes text in a file.",
    cp: "read_file and then write_file copy a file.",
    copy: "read_file and then write_file copy a file."
  };

  /**
   * Git's surface is decided per subcommand and per caller, not by the executable alone.
   *
   * Routing the git tools through here is what gives them cancellation, output bounds and an audit
   * trail; before this they called the process manager directly, so Stop did not reach them and a
   * push could complete after the user cancelled it.
   */
  private evaluateGit(plan: CommandPlan): CommandDecision {
    const args = plan.args.filter(a => !a.startsWith('-'));
    const subcommand = (args[0] ?? '').toLowerCase();
    const flags = plan.args.filter(a => a.startsWith('-')).map(a => a.toLowerCase());
    const has = (...names: string[]) => names.some(n => flags.includes(n));

    if (!subcommand) {
      return { decision: "DENY", category: "UNKNOWN", reason: "git requires a subcommand." };
    }

    if (CommandPolicy.GIT_FORBIDDEN_SUBCOMMANDS.has(subcommand)) {
      return {
        decision: "DENY",
        category: "DESTRUCTIVE",
        reason: `git ${subcommand} is permanently forbidden: it rewrites history, reaches the network unsupervised, or changes repository configuration.`
      };
    }

    // Destructive flag combinations, forbidden regardless of who is asking.
    if (subcommand === 'reset' && has('--hard', '--merge', '--keep')) {
      return { decision: "DENY", category: "DESTRUCTIVE", reason: "git reset --hard discards uncommitted work and is permanently forbidden." };
    }
    if (subcommand === 'clean' && has('-f', '-fd', '-fdx', '-d', '-x', '--force')) {
      return { decision: "DENY", category: "DESTRUCTIVE", reason: "git clean deletes untracked files and is permanently forbidden." };
    }
    if ((subcommand === 'checkout' || subcommand === 'switch' || subcommand === 'restore') && has('-f', '--force', '--discard-changes')) {
      return { decision: "DENY", category: "DESTRUCTIVE", reason: `git ${subcommand} --force discards uncommitted work and is permanently forbidden.` };
    }
    if (subcommand === 'push' && has('-f', '--force', '--force-with-lease', '--delete', '--mirror', '--prune')) {
      return { decision: "DENY", category: "DESTRUCTIVE", reason: "A force, delete, mirror or prune push rewrites remote history and is permanently forbidden." };
    }
    if (subcommand === 'branch' && has('-d', '-D', '--delete', '-m', '-M', '--move')) {
      return { decision: "DENY", category: "DESTRUCTIVE", reason: "Deleting or renaming a branch is permanently forbidden." };
    }
    if (subcommand === 'tag' && has('-d', '--delete')) {
      return { decision: "DENY", category: "DESTRUCTIVE", reason: "Deleting a tag is permanently forbidden." };
    }
    if (subcommand === 'stash' && args.slice(1).some(a => ['drop', 'clear', 'pop'].includes(a.toLowerCase()))) {
      return { decision: "DENY", category: "DESTRUCTIVE", reason: "Dropping or popping a stash can discard work and is permanently forbidden." };
    }
    if (subcommand === 'reset') {
      // A soft or mixed reset still moves HEAD; only the governed tools may do it.
      return plan.source === "GIT"
        ? { decision: "ALLOW", category: "SAFE_DEVELOPMENT", reason: "Governed git tool performing a non-destructive reset." }
        : { decision: "DENY", category: "RESTRICTED", reason: "git reset is available only to COMU's governed git tools." };
    }

    if (CommandPolicy.GIT_READONLY.has(subcommand)) {
      return { decision: "ALLOW", category: "OBSERVABILITY", reason: `git ${subcommand} only reads repository state.` };
    }

    if (CommandPolicy.GIT_GOVERNED.has(subcommand)) {
      if (plan.source === "GIT") {
        return { decision: "ALLOW", category: "SAFE_DEVELOPMENT", reason: `Governed git tool performing git ${subcommand}.` };
      }
      return {
        decision: "DENY",
        category: "RESTRICTED",
        reason: `git ${subcommand} is available only to COMU's governed git tools, which apply staging limits, commit validation and human approval. It cannot be run from the terminal.`
      };
    }

    return { decision: "DENY", category: "UNKNOWN", reason: `git ${subcommand} is not on the allowed subcommand list.` };
  }

  private hasShellInjection(str: string): boolean {
    return CommandPolicy.SHELL_INJECTION_CHARS.test(str);
  }

  private isInlineInterpreter(exec: string, args: string[]): boolean {
    if (exec === 'node' && (args.includes('-e') || args.includes('--eval'))) return true;
    if ((exec === 'python' || exec === 'python3' || exec === 'py') && (args.includes('-c') || args.includes('--command'))) return true;
    // npx -c (npm exec -c) runs its argument through a shell.
    const execCall = args.includes('-c') || args.includes('--call');
    if (exec === 'npx' && execCall) return true;
    if (exec === 'npm' && args[0] === 'exec' && execCall) return true;
    if (exec === 'ruby' && args.includes('-e')) return true;
    if (exec === 'php' && args.includes('-r')) return true;
    return false;
  }
}
