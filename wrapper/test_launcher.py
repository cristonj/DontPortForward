"""Runs the real launcher against throwaway git repositories."""

import json
import os
import shutil
import signal
import subprocess
import sys
import time
import unittest
from pathlib import Path
from tempfile import mkdtemp
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent))

import launcher

GOOD = """
import os, signal, sys, time
with open(os.environ["AGENT_LOG"], "a") as log:
    log.write("{name} " + str(os.getpid()) + "\\n")
signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
while True:
    time.sleep(0.05)
"""
CRASH = """
import os, sys
with open(os.environ["AGENT_LOG"], "a") as log:
    log.write("{name} 0\\n")
sys.exit(1)
"""
# The launcher restarts itself with the same arguments, so this sets the short timings again.
DRIVER = """
import sys
sys.path.insert(0, {wrapper!r})
import launcher
launcher.UPDATE_INTERVAL_S = 0.3
launcher.HEALTHY_AFTER_S = 1.5
launcher.MAX_BACKOFF_S = 0.2
launcher.main()
"""


def git(cwd, *args):
    identity = ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"]
    command = ["git", *identity, *args]
    return subprocess.run(command, cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


class RepoTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, ignore_errors=True)
        self.origin, self.source, self.clone = (self.tmp / n for n in ("origin.git", "source", "clone"))
        git(self.tmp, "init", "-q", "--bare", "-b", "main", str(self.origin))
        git(self.tmp, "clone", "-q", str(self.origin), str(self.source))
        git(self.source, "checkout", "-q", "-b", "main")
        (self.source / "agent" / "dpf").mkdir(parents=True)
        (self.source / "agent" / "dpf" / "__init__.py").write_text("")
        (self.source / "wrapper").mkdir()
        shutil.copy(launcher.__file__, self.source / "wrapper" / "launcher.py")
        self.first = self.publish(GOOD.replace("{name}", "one"))
        git(self.tmp, "clone", "-q", str(self.origin), str(self.clone))

    def publish(self, code, message="change"):
        (self.source / "agent" / "main.py").write_text(code)
        git(self.source, "add", "-A")
        git(self.source, "commit", "-q", "-m", message)
        git(self.source, "push", "-q", "-u", "origin", "main")
        return git(self.source, "rev-parse", "HEAD")

    def head(self):
        return git(self.clone, "rev-parse", "HEAD")


class UpdaterTest(RepoTest):
    def setUp(self):
        super().setUp()
        self.updater = launcher.Updater(self.clone)

    def test_updates_only_when_there_is_something_new(self):
        self.assertFalse(self.updater.update())
        second = self.publish("print('two')")
        self.assertTrue(self.updater.update())
        self.assertEqual(self.head(), second)
        self.assertTrue(self.updater.on_trial)
        self.updater.accept()
        self.assertFalse(self.updater.on_trial)

    def test_untracked_files_do_not_block_an_update(self):
        (self.clone / "agent" / "serviceAccountKey.json").write_text("{}")
        second = self.publish("print('two')")
        self.assertTrue(self.updater.update())
        self.assertEqual(self.head(), second)
        self.assertTrue((self.clone / "agent" / "serviceAccountKey.json").exists())

    def test_never_overwrites_local_edits(self):
        (self.clone / "agent" / "main.py").write_text("print('mine')")
        self.publish("print('two')")
        self.assertFalse(self.updater.update())
        self.assertEqual((self.clone / "agent" / "main.py").read_text(), "print('mine')")

    def test_leaves_a_clone_with_its_own_commits(self):
        git(self.clone, "commit", "-q", "--allow-empty", "-m", "mine")
        mine = self.head()
        self.publish("print('two')")
        self.assertFalse(self.updater.update())
        self.assertEqual(self.head(), mine)

    def test_code_that_does_not_compile_is_undone_and_skipped(self):
        self.publish("def broken(:")
        self.assertFalse(self.updater.update())
        self.assertEqual(self.head(), self.first)
        self.assertFalse(self.updater.update())
        fixed = self.publish("print('fixed')")
        self.assertTrue(self.updater.update())
        self.assertEqual(self.head(), fixed)

    def test_rollback_skips_untested_updates_in_between(self):
        self.publish("print('two')")
        self.assertTrue(self.updater.update())
        self.publish("print('three')")
        self.assertTrue(self.updater.update())
        self.assertTrue(self.updater.rollback())
        self.assertEqual(self.head(), self.first)

    def test_lock_from_an_interrupted_command_is_removed_once_old(self):
        latest = self.publish(GOOD.replace("{name}", "two"))
        locks = [self.clone / ".git" / "index.lock", self.clone / ".git" / "refs" / "remotes" / "origin" / "main.lock"]
        for lock in locks:
            lock.touch()
        self.assertFalse(self.updater.update())
        self.assertTrue(all(lock.exists() for lock in locks))  # Another command may still be running.
        for lock in locks:
            os.utime(lock, (0, 0))
        self.assertFalse(self.updater.update())
        self.assertFalse(any(lock.exists() for lock in locks))
        self.assertTrue(self.updater.update())
        self.assertEqual(self.head(), latest)

    def test_unreachable_origin_is_not_fatal(self):
        shutil.move(self.origin, self.tmp / "gone")
        self.assertFalse(self.updater.update())

    def test_damaged_state_file_is_ignored(self):
        self.updater.state_file.write_text("[")
        self.publish("print('two')")
        self.assertTrue(self.updater.update())

    def test_plain_folder_runs_without_updates(self):
        shutil.rmtree(self.clone / ".git", ignore_errors=True)
        if (self.clone / ".git").exists():
            self.skipTest("Could not remove .git")
        self.assertFalse(launcher.Updater(self.clone).update())


class SettingsTest(unittest.TestCase):
    def hours(self, text):
        root = Path(mkdtemp())
        self.addCleanup(shutil.rmtree, root, ignore_errors=True)
        (root / "web").mkdir()
        (root / "web" / ".env.local").write_text(text)
        with mock.patch.dict(os.environ):
            os.environ.pop("DPF_REBOOT_HOURS", None)
            return launcher.reboot_interval(root) / 3600

    def test_reboot_is_off_unless_asked_for(self):
        self.assertEqual(self.hours("DEVICE_ID=pi\n"), 0)
        self.assertEqual(self.hours("DPF_REBOOT_HOURS=0"), 0)
        self.assertEqual(self.hours("#DPF_REBOOT_HOURS=24"), 0)
        self.assertEqual(self.hours("DPF_REBOOT_HOURS=soon"), 0)

    def test_reboot_interval(self):
        self.assertEqual(self.hours("A=1\r\nDPF_REBOOT_HOURS=24\r\n"), 24)
        self.assertEqual(self.hours('DPF_REBOOT_HOURS = "24"'), 24)
        self.assertEqual(self.hours("DPF_REBOOT_HOURS=0.01"), 1)

    def test_uptime_is_known_here(self):
        self.assertGreater(launcher.uptime(), 0)


@unittest.skipIf(os.name == "nt", "exec replaces the process only on POSIX")
class LauncherProcessTest(RepoTest):
    def setUp(self):
        super().setUp()
        self.log = self.tmp / "agent.log"
        driver = self.tmp / "driver.py"
        driver.write_text(DRIVER.format(wrapper=str(self.clone / "wrapper")))
        env = {**os.environ, "AGENT_LOG": str(self.log), "DPF_REBOOT_HOURS": "0"}
        self.output = open(self.tmp / "launcher.log", "w+")  # noqa: SIM115
        self.addCleanup(self.output.close)
        self.process = subprocess.Popen([sys.executable, str(driver)], env=env, stdout=self.output, stderr=self.output)
        self.addCleanup(self.stop)

    def stop(self):
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait()
        for _, pid in self.starts():
            if pid:
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass

    def starts(self):
        lines = self.log.read_text().splitlines() if self.log.exists() else []
        return [(line.split()[0], int(line.split()[1])) for line in lines if line.count(" ") == 1]

    def wait_for(self, check, what):
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline:
            if check():
                return
            time.sleep(0.05)
        self.output.seek(0)
        raise AssertionError(f"{what}: {self.starts()}\n{self.output.read()}")

    def running(self, pid):
        try:
            os.kill(pid, 0)
            return True
        except ProcessLookupError:
            return False

    def test_updates_a_running_agent_and_stops_the_old_one(self):
        self.wait_for(lambda: self.starts(), "first agent")
        old = self.starts()[0][1]
        self.publish(GOOD.replace("{name}", "two"))
        self.wait_for(lambda: self.starts()[-1][0] == "two", "second agent")
        self.assertFalse(self.running(old))
        state = self.clone / ".git" / "dpf-update.json"
        self.wait_for(lambda: json.loads(state.read_text()) == {}, "update accepted")
        self.assertIsNone(self.process.poll())

    def test_returns_to_the_working_agent_when_an_update_keeps_crashing(self):
        self.wait_for(lambda: self.starts(), "first agent")
        self.publish(CRASH.replace("{name}", "bad"))
        self.wait_for(lambda: [n for n, _ in self.starts()][-2:] == ["bad", "one"], "rollback")
        self.assertEqual(self.head(), self.first)
        self.publish(GOOD.replace("{name}", "fixed"))
        self.wait_for(lambda: self.starts()[-1][0] == "fixed", "fixed agent")

    def test_restarts_an_agent_that_dies(self):
        self.wait_for(lambda: self.starts(), "first agent")
        os.kill(self.starts()[0][1], signal.SIGKILL)
        self.wait_for(lambda: len(self.starts()) == 2, "second start")

    def test_sigterm_stops_the_agent_too(self):
        self.wait_for(lambda: self.starts(), "first agent")
        self.process.terminate()
        self.assertEqual(self.process.wait(timeout=10), 0)
        self.assertFalse(self.running(self.starts()[0][1]))


if __name__ == "__main__":
    unittest.main()
