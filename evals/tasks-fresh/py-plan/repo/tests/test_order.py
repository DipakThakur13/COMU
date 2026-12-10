import unittest

from build.order import order


class OrderTest(unittest.TestCase):
    def test_a_task_comes_after_what_it_needs(self):
        self.assertEqual(order({"app": ["lib"], "lib": []}), ["lib", "app"])


if __name__ == "__main__":
    unittest.main()
