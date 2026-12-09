#!/usr/bin/env python3
"""Readable trace of one benchmark run: what the agent said, each tool call and its result.

    python3 evals/trace.py evals/results/<label>/logs/<task>.log [--full]
"""
import json
import sys

path = sys.argv[1]
full = "--full" in sys.argv
text = open(path, encoding="utf-8", errors="replace").read()
stdout = text.split("--- stdout ---", 1)[1].split("--- stderr ---", 1)
width = 2000 if full else 240


def short(value, n=width):
    s = value if isinstance(value, str) else json.dumps(value)
    s = s.replace("\n", "\\n")
    return s if len(s) <= n else s[:n] + "…"


SKIP = {"model.token_delta", "agent.status", "model_request.created", "model_request.started", "plan.step.started",
        "plan.step.completed", "context.repo_mapped", "task.sandbox", "turn.started", "task.started"}
for line in stdout[0].splitlines():
    try:
        e = json.loads(line)
    except ValueError:
        continue
    t = e.get("type")
    if t in SKIP:
        continue
    if t == "step":  # reference agent
        print(f"[step {e['step']}] {short(e.get('text', ''))}  -> {e.get('calls')}")
    elif t == "tool":
        print(f"   {e['name']}({short(e['args'], 200)})\n      = {short(e['output'], 300)}")
    elif t == "tool.started":
        print(f"   {e.get('tool')}({short(e.get('target', e.get('args', '')), 200)})")
    elif t in ("tool.completed", "tool.failed"):
        out = e.get("result", e.get("error", e.get("output", "")))
        print(f"      {'=' if t == 'tool.completed' else '!'} {short(out, 300)}")
    elif t == "model_request.succeeded":
        if e.get("text"):
            print(f"[model] {short(e['text'])}")
    elif t == "plan.created":
        print("[plan] " + " / ".join(s["title"] for s in e["plan"]["steps"]))
    elif t in ("model.message", "agent.message", "message.completed"):
        print(f"[say] {short(e.get('text', e.get('content', '')))}")
    else:
        print(f"<{t}> {short({k: v for k, v in e.items() if k not in ('eventId', 'taskId', 'timestamp', 'type')}, 300)}")
print("STDERR:", short(stdout[1].strip(), 1500))
