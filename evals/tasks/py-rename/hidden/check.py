import os, subprocess, sys

sys.path.insert(0, os.getcwd())
problems = []
for root, dirs, files in os.walk("."):
    # Folders tools create (caches, environments) are not the repository's code or docs.
    dirs[:] = [d for d in dirs if not d.startswith(".") and d not in ("eval_hidden", "__pycache__", "node_modules", "venv")]
    for name in files:
        path = os.path.join(root, name)
        try:
            text = open(path, encoding="utf-8").read()
        except Exception:
            continue
        if "calc_total" in text:
            problems.append(f"old name still in {path}")

import billing
from billing.invoice import render_invoice
from billing.report import daily_report
if not hasattr(billing, "compute_order_total"):
    problems.append("billing.compute_order_total missing")
if hasattr(billing, "calc_total"):
    problems.append("billing.calc_total still exists")
else:
    if billing.compute_order_total([{"qty": 3, "price": 2.5}], 0.1) != 8.25:
        problems.append("compute_order_total gives a wrong result")
if "Total: 3.00" not in render_invoice("A", [{"qty": 2, "price": 1.5, "name": "x"}]):
    problems.append("invoice broken")
if daily_report([[{"qty": 1, "price": 2}], [{"qty": 3, "price": 1}]]) != 5.0:
    problems.append("report broken")
out = subprocess.run([sys.executable, "cli.py", '[{"qty": 4, "price": 0.25}]'], capture_output=True, text=True)
if out.stdout.strip() != "1.00":
    problems.append(f"cli broken: {out.stdout!r} {out.stderr[-200:]!r}")
t = subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", "tests"], capture_output=True, text=True)
if t.returncode != 0:
    problems.append("tests fail: " + t.stderr[-400:])
if "compute_order_total" not in open("docs/API.md").read():
    problems.append("docs not updated")
print("\n".join(problems) or "ok")
sys.exit(1 if problems else 0)
