import copy
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

import app.config as cfg
from app.config import load_config

ORIGINAL = copy.deepcopy(cfg.DEFAULTS)


def write(data):
    path = os.path.join(tempfile.mkdtemp(), "c.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f)
    return path


class Hidden(unittest.TestCase):
    def setUp(self):
        cfg.DEFAULTS.clear()
        cfg.DEFAULTS.update(copy.deepcopy(ORIGINAL))

    def test_defaults_only(self):
        self.assertEqual(load_config(env={}), ORIGINAL)

    def test_file_merges_deeply(self):
        c = load_config(write({"server": {"port": 9000}, "db": {"pool": 1}}), env={})
        self.assertEqual(c["server"], {"host": "127.0.0.1", "port": 9000, "debug": False})
        self.assertEqual(c["db"], {"url": "sqlite:///app.db", "pool": 1, "timeout": 2.5})

    def test_lists_replace(self):
        c = load_config(write({"features": ["beta"]}), env={})
        self.assertEqual(c["features"], ["beta"])

    def test_file_values_kept_as_they_are(self):
        c = load_config(write({"server": {"port": "9000", "debug": "true"}}), env={})
        self.assertEqual(c["server"]["port"], "9000")
        self.assertEqual(c["server"]["debug"], "true")

    def test_env(self):
        env = {"APP_SERVER__PORT": "9100", "APP_SERVER__DEBUG": "TRUE", "APP_DB__TIMEOUT": "0.5", "APP_DB__URL": "postgres://x", "HOME": "/root", "XAPP_DB__POOL": "3"}
        c = load_config(env=env)
        self.assertEqual(c["server"]["port"], 9100)
        self.assertIs(c["server"]["debug"], True)
        self.assertEqual(c["db"]["timeout"], 0.5)
        self.assertEqual(c["db"]["url"], "postgres://x")
        self.assertEqual(c["db"]["pool"], 5)
        self.assertNotIn("home", c)

    def test_env_defaults_to_os_environ(self):
        with mock.patch.dict(os.environ, {"APP_DB__POOL": "12"}):
            self.assertEqual(load_config()["db"]["pool"], 12)

    def test_args(self):
        c = load_config(env={}, args=["--set", "server.port=7000", "--set", "server.debug=false", "--set", "db.url=a=b"])
        self.assertEqual(c["server"]["port"], 7000)
        self.assertIs(c["server"]["debug"], False)
        self.assertEqual(c["db"]["url"], "a=b")

    def test_precedence(self):
        path = write({"server": {"port": 1}, "db": {"pool": 1}, "features": ["file"]})
        c = load_config(path, env={"APP_SERVER__PORT": "2", "APP_DB__POOL": "2"}, args=["--set", "server.port=3"])
        self.assertEqual(c["server"]["port"], 3)
        self.assertEqual(c["db"]["pool"], 2)
        self.assertEqual(c["features"], ["file"])
        self.assertEqual(c["server"]["host"], "127.0.0.1")

    def test_new_keys_are_created(self):
        c = load_config(env={"APP_CACHE__REDIS__HOST": "r1"}, args=["--set", "metrics.port=9090"])
        self.assertEqual(c["cache"], {"redis": {"host": "r1"}})
        self.assertEqual(c["metrics"], {"port": 9090})

    def test_coercion(self):
        c = load_config(env={}, args=["--set", "a.b=-3", "--set", "a.c=1e3", "--set", "a.d=hello", "--set", "a.e=True", "--set", "a.f=", "--set", "a.g=3.0"])
        self.assertEqual(c["a"], {"b": -3, "c": 1000.0, "d": "hello", "e": True, "f": "", "g": 3.0})
        self.assertIsInstance(c["a"]["b"], int)
        self.assertIsInstance(c["a"]["g"], float)

    def test_set_without_equals(self):
        with self.assertRaises(ValueError):
            load_config(env={}, args=["--set", "server.port"])

    def test_nothing_shared_between_calls(self):
        path = write({"server": {"port": 9000}, "features": ["beta"]})
        c1 = load_config(path, env={})
        c1["server"]["port"] = 1
        c1["features"].append("x")
        c1["db"]["pool"] = 99
        self.assertEqual(cfg.DEFAULTS, ORIGINAL)
        c2 = load_config(path, env={})
        self.assertEqual(c2["server"]["port"], 9000)
        self.assertEqual(c2["features"], ["beta"])
        self.assertEqual(c2["db"]["pool"], 5)
        c3 = load_config(env={})
        c3["features"].append("y")
        self.assertEqual(load_config(env={})["features"], ["search"])

    def test_server_passes_set_options(self):
        root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        env = {k: v for k, v in os.environ.items() if not k.startswith("APP_")}
        path = write({"server": {"host": "0.0.0.0"}})
        r = subprocess.run([sys.executable, "-m", "app.server", path, "--set", "server.port=7001", "--set", "db.pool=3"], cwd=root, env=env, capture_output=True, text=True, timeout=60)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("listening on 0.0.0.0:7001 (debug=False), db pool 3", r.stdout)


if __name__ == "__main__":
    unittest.main()
