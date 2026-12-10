import unittest

from app.config import load_config


class ConfigTest(unittest.TestCase):
    def test_defaults(self):
        config = load_config()
        self.assertEqual(config["server"]["port"], 8000)
        self.assertEqual(config["features"], ["search"])


if __name__ == "__main__":
    unittest.main()
