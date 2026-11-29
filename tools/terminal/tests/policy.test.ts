import { describe, it, beforeEach } from 'vitest';
import { expect } from 'chai';
import { CommandPolicy } from '../src/policy';
import { CommandPlan } from '../src/command_plan';

describe('CommandPolicy', () => {
  let policy: CommandPolicy;

  beforeEach(() => {
    policy = new CommandPolicy();
  });

  it('should allow safe development commands', () => {
    const plan: CommandPlan = {
      executable: 'npm',
      args: ['test'],
      cwd: '/tmp',
      source: 'AGENT'
    };
    const decision = policy.evaluate(plan);
    expect(decision.decision).to.equal('ALLOW');
    expect(decision.category).to.equal('SAFE_DEVELOPMENT');
  });

  it('should deny shell injection', () => {
    const plan: CommandPlan = {
      executable: 'npm',
      args: ['test', ';', 'rm', '-rf', '/'],
      cwd: '/tmp',
      source: 'AGENT'
    };
    const decision = policy.evaluate(plan);
    expect(decision.decision).to.equal('DENY');
    expect(decision.category).to.equal('RESTRICTED');
  });

  it('should deny inline interpreters', () => {
    const plan: CommandPlan = {
      executable: 'node',
      args: ['-e', 'console.log(process.env)'],
      cwd: '/tmp',
      source: 'AGENT'
    };
    const decision = policy.evaluate(plan);
    expect(decision.decision).to.equal('DENY');
    expect(decision.category).to.equal('RESTRICTED');
  });

  it('should deny destructive commands', () => {
    const plan: CommandPlan = {
      executable: 'rm',
      args: ['-rf', '/tmp'],
      cwd: '/tmp',
      source: 'AGENT'
    };
    const decision = policy.evaluate(plan);
    expect(decision.decision).to.equal('DENY');
    expect(decision.category).to.equal('DESTRUCTIVE');
  });

  it('should deny network commands', () => {
    const plan: CommandPlan = {
      executable: 'curl',
      args: ['http://example.com'],
      cwd: '/tmp',
      source: 'AGENT'
    };
    const decision = policy.evaluate(plan);
    expect(decision.decision).to.equal('DENY');
    expect(decision.category).to.equal('NETWORK');
  });
});

describe('CommandPolicy: refusals that say what to do instead', () => {
  const policy = new CommandPolicy();
  const plan = (executable: string, ...args: string[]): CommandPlan => ({ executable, args, cwd: '/tmp', source: 'AGENT' });

  it('allows npx, which npm exec already allowed, and python under its other names', () => {
    for (const p of [plan('npx', 'tsc', '--init'), plan('npx.cmd', 'prisma', 'generate'), plan('python3', 'manage.py', 'test'), plan('py', '-m', 'pytest')]) {
      expect(policy.evaluate(p).decision).to.equal('ALLOW');
    }
  });

  it('still refuses inline code through them', () => {
    for (const p of [plan('npx', '-c', 'echo hi'), plan('npm', 'exec', '--call', 'x'), plan('py', '-c', 'print(1)'), plan('python3', '-c', 'import os')]) {
      expect(policy.evaluate(p).decision).to.equal('DENY');
    }
  });

  it('points mkdir, ls, cat and grep at the tool that does the job', () => {
    expect(policy.evaluate(plan('mkdir', '-p', 'src/models')).reason).to.match(/write_file and create_file create any missing folders/);
    expect(policy.evaluate(plan('ls', 'src')).reason).to.match(/list_directory/);
    expect(policy.evaluate(plan('cat', 'a.ts')).reason).to.match(/read_file/);
    expect(policy.evaluate(plan('grep', 'x')).reason).to.match(/search_text/);
  });

  it('lists what is allowed for anything else it refuses', () => {
    expect(policy.evaluate(plan('docker', 'ps')).reason).to.match(/not on the allowed development tools list\. Commands allowed: node, npm, npx, pnpm/);
  });
});
