import json, os, shutil, subprocess, sys

MUTANTS = json.loads(open("eval_hidden/mutants.json").read())
orig = open("eval_hidden/inventory.orig.py").read()
if open("inventory.py").read() != orig:
    print("inventory.py was changed"); sys.exit(1)
if not os.path.exists("tests/test_inventory.py"):
    print("no tests/test_inventory.py"); sys.exit(1)

def suite_passes():
    r = subprocess.run([sys.executable, "-m", "unittest", "discover", "-s", "tests"], capture_output=True, text=True, timeout=120)
    return r.returncode == 0, r.stderr[-600:]

ok, err = suite_passes()
if not ok:
    print("the suite fails on the real code:", err); sys.exit(1)
killed = []
try:
    for name, (a, b) in MUTANTS.items():
        assert a in orig, name
        open("inventory.py", "w").write(orig.replace(a, b, 1))
        if not suite_passes()[0]:
            killed.append(name)
finally:
    open("inventory.py", "w").write(orig)
print(f"killed {len(killed)}/{len(MUTANTS)}: {killed}")
sys.exit(0 if len(killed) >= len(MUTANTS) - 1 else 1)
