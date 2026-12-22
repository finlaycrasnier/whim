"""Each script starts in an empty folder with no network and no data, and fails cleanly."""
import os
import unittest

import support

SCRIPTS = sorted(n for n in os.listdir(support.SCRIPTS) if n.endswith(".py"))
CODE_FAULTS = ("ModuleNotFoundError", "ImportError", "SyntaxError", "IndentationError", "NameError", "AttributeError")


class EveryScriptRuns(unittest.TestCase):
    def test_no_argument_gives_a_usage_or_no_input_message_and_no_traceback(self):
        for name in SCRIPTS:
            with self.subTest(script=name), support.temp_folder() as tmp:
                bin_dir, marker = support.make_fake_curl(tmp)
                work = os.path.join(tmp, "work")
                os.makedirs(work)
                result = support.run_script(name, [], cwd=work, bin_dir=bin_dir)
                self.assertIn(result.returncode, (1, 2), f"{name}: exit {result.returncode}\n{result.stderr}")
                self.assertNotIn("Traceback", result.stderr, f"{name}\n{result.stderr}")
                self.assertTrue(result.stdout.strip() or result.stderr.strip(), f"{name} printed nothing")
                self.assertFalse(os.path.exists(marker), f"{name} tried to reach the network")
                self.assertEqual(os.listdir(work), [], f"{name} left files in the working folder")

    def test_a_missing_input_folder_is_not_a_code_fault(self):
        for name in SCRIPTS:
            args = ["--help"] if name == "fetch.py" else [os.path.join("no", "such", "folder")]
            with self.subTest(script=name), support.temp_folder() as tmp:
                bin_dir, marker = support.make_fake_curl(tmp)
                result = support.run_script(name, args, cwd=tmp, bin_dir=bin_dir)
                for fault in CODE_FAULTS:
                    self.assertNotIn(fault, result.stderr, f"{name}\n{result.stderr}")
                self.assertFalse(os.path.exists(marker), f"{name} tried to reach the network")


if __name__ == "__main__":
    unittest.main()
