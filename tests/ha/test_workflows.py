"""Repository safeguards. Use the YAML dependency in the HA test environments."""
from pathlib import Path
import unittest

import yaml


WORKFLOWS = Path(__file__).resolve().parents[2] / ".github" / "workflows"


def workflow(name):
    # Preserve GitHub's "on" key as a string.
    return yaml.load((WORKFLOWS / f"{name}.yml").read_text(), Loader=yaml.BaseLoader)


class WorkflowTests(unittest.TestCase):
    def test_required_check_names_and_triggers(self):
        # Coordinate name changes with the live GitHub ruleset.
        for file, job, name in (
            ("tests", "regression-gate", "Regression gate"),
            ("hacs", "validate", "HACS validation"),
            ("hassfest", "validate", "Hassfest validation"),
        ):
            with self.subTest(file=file):
                spec = workflow(file)
                self.assertIn("pull_request", spec["on"])
                self.assertEqual(
                    spec["jobs"][job]["name"], name + " (${{ github.event_name }})"
                )

    def test_gate_covers_every_regression_job(self):
        jobs = workflow("tests")["jobs"]
        gate = jobs["regression-gate"]
        self.assertEqual(gate["if"], "always()")
        self.assertEqual(set(gate["needs"]), set(jobs) - {"regression-gate"})
        for job in gate["needs"]:
            self.assertIn("needs." + job + ".result", str(gate["steps"]))

    def test_release_publishes_a_tag_without_writing_main(self):
        spec = workflow("release")
        self.assertEqual(set(spec["on"]), {"workflow_dispatch"})
        release = spec["jobs"]["release"]
        self.assertEqual(release["needs"], "tests")
        self.assertEqual(release["if"], "github.ref == 'refs/heads/main'")
        scripts = "\n".join(step.get("run", "") for step in release["steps"])
        self.assertNotIn("HEAD:refs/heads/main", scripts)
        self.assertNotIn("git commit ", scripts)
        self.assertIn('"$GITHUB_SHA:refs/tags/v$VERSION"', scripts)
