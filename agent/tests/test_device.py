import os
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import mock

from dpf import device as device_module
from dpf import retry, settings
from dpf.device import Device, startup_command

from .fake_firestore import FakeFirestore


class DeviceTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.shared = Path(folder.name)
        self.marker = self.shared / "ran.txt"
        syncer = mock.Mock(first_pass=SimpleNamespace(wait=lambda timeout: True))
        self.db = FakeFirestore()
        self.device = Device("pi", self.db, syncer)
        self.addCleanup(self.stop)
        for patch in (
            mock.patch.object(settings, "SHARED_DIR", self.shared),
            mock.patch.object(retry, "_interruptible_sleep", return_value=True),
            mock.patch.dict(os.environ, {"ALLOWED_EMAILS": " a@example.com, ,b@example.com"}),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def stop(self):
        for command in self.device.active.values():
            command.interrupt()
            command.join(10)

    @property
    def commands(self):
        return self.device.ref.collection("commands")

    def appending_command(self):
        script = self.shared / "append.py"
        script.write_text(f"open({str(self.marker)!r}, 'a').write('x')", encoding="utf-8")
        return f'"{sys.executable}" "{script}"'

    def test_register_writes_what_clients_read(self):
        self.device.register()
        data = self.device.ref.data
        info = {"hostname", "platform", "release", "version", "ip", "stats", "git"}
        state = {"last_seen", "status", "polling_rate", "allowed_emails"}
        self.assertLessEqual(info | state, set(data))
        self.assertEqual(data["allowed_emails"], ["a@example.com", "b@example.com"])

    def test_register_keeps_other_fields_and_saved_settings(self):
        self.device.ref.set({"startup_file": "main.py", "polling_rate": 5})
        self.device.register()
        self.assertEqual(self.device.ref.data["startup_file"], "main.py")
        self.assertEqual(self.device.ref.data["polling_rate"], 5)
        self.assertEqual(self.device.config.polling_rate, 5)

    def test_unreadable_settings_are_not_replaced_by_defaults(self):
        self.device.ref.set({"polling_rate": 5})
        with mock.patch.object(self.device, "_read_device", return_value=None):
            self.device.register()
        self.assertEqual(self.device.ref.data["polling_rate"], 5)

    def test_heartbeat_updates_status(self):
        self.device.register()
        self.assertTrue(self.device.send_heartbeat())
        self.assertLessEqual({"cpu_percent", "memory_percent", "boot_time"}, set(self.device.ref.data["stats"]))
        self.db.offline.set()
        self.assertFalse(self.device.send_heartbeat())

    def test_old_commands_are_closed_and_not_run(self):
        self.commands.document("old").set({"status": "pending", "command": self.appending_command()})
        self.commands.document("was_running").set({"status": "processing", "command": "x", "output": "so far"})
        self.device.step()
        self.assertEqual(self.commands.docs["old"].data["status"], "cancelled")
        self.assertEqual(self.commands.docs["was_running"].data["status"], "completed")
        self.assertEqual(self.commands.docs["was_running"].data["output"], "so far")
        self.assertFalse(self.marker.exists())

    def test_new_command_runs_once_even_if_it_still_looks_pending(self):
        self.device.step()
        ref = self.commands.document("new")
        ref.set({"status": "pending", "command": self.appending_command()})
        self.device.step()
        ref.wait_for(lambda d: d["status"] == "completed")
        ref.update({"status": "pending"})  # As if every write had been lost.
        self.device.step()
        self.device.step()
        self.stop()
        self.assertEqual(self.marker.read_text(), "x")

    def test_boot_without_network_starts_the_startup_file_later(self):
        (self.shared / "main.py").write_text(f"open({str(self.marker)!r}, 'a').write('x')", encoding="utf-8")
        self.device.ref.set({"startup_file": "main.py"})
        self.db.offline.set()
        self.device.step()
        self.assertFalse(self.device.active)
        self.db.offline.clear()
        self.device.step()
        self.device.step()
        startup = [d for name, d in self.commands.docs.items() if name.startswith("startup_")]
        self.assertEqual(len(startup), 1)
        startup[0].wait_for(lambda d: d["status"] == "completed")
        self.assertTrue(startup[0].data["is_startup"])
        self.assertEqual(self.marker.read_text(), "x")

    def test_unsaved_results_are_sent_when_the_network_returns(self):
        ref = self.commands.document("done")
        ref.set({"status": "processing"})
        self.device._save_later(ref, {"status": "completed"})
        self.db.offline.set()
        self.device._save_unsaved()
        self.assertEqual(ref.data["status"], "processing")
        self.db.offline.clear()
        self.device._save_unsaved()
        self.assertEqual(ref.data["status"], "completed")

    def test_healthy_listeners_need_no_polling(self):
        self.db.listeners_work = True
        self.device._watch_config()
        self.device.step()
        self.device.step()
        before = self.db.requests
        for _ in range(10):
            self.device.step()
        self.assertEqual(self.db.requests, before)

    def test_quiet_listeners_are_replaced(self):
        self.db.listeners_work = True
        self.device._watch_config()
        self.device.step()
        self.device._last_event -= 3600
        ref = self.commands.document("missed")
        ref.set({"status": "pending", "command": self.appending_command()})
        self.device.step()
        ref.wait_for(lambda d: d["status"] == "completed")
        self.assertEqual(len(self.device.ref.watchers), 1)

    def test_changed_files_sync_at_once(self):
        self.device.ref.set({})
        self.device._watch_config()
        self.device.syncer.sync_soon.assert_not_called()
        self.device.ref.update({"files_changed_at": 1})
        self.device.ref.update({"polling_rate": 7})
        self.device.syncer.sync_soon.assert_called_once()

    def test_shutdown_stops_running_commands_before_exit(self):
        self.device.step()
        script = self.shared / "forever.py"
        script.write_text("import time; time.sleep(60)", encoding="utf-8")
        ref = self.commands.document("forever")
        ref.set({"status": "pending", "command": f'"{sys.executable}" "{script}"'})
        self.device.step()
        ref.wait_for(lambda _: self.device.active["forever"].running)
        with mock.patch.object(device_module.os, "_exit") as leave:
            self.device.shutdown()
        leave.assert_called_once_with(0)
        self.assertFalse(self.device.active["forever"].running)
        self.assertFalse(self.device.start_command("late", {"command": "true"}))


class StartupCommandTest(unittest.TestCase):
    def test_python_command_matches_what_monitoring_scripts_expect(self):
        with (
            mock.patch("shutil.which", return_value="/usr/bin/python"),
            mock.patch.object(settings, "SHARED_DIR", Path("/home/pi/DontPortForward/agent/shared")),
        ):
            path = Path("/home/pi/DontPortForward/agent/shared/main.py")
            self.assertEqual(startup_command("main.py"), f"python {path}")

    def test_spaces_are_quoted(self):
        self.assertRegex(startup_command("my script.sh"), r"^bash ['\"].*my script\.sh['\"]$")

    def test_unknown_files_are_skipped(self):
        self.assertIsNone(startup_command("notes.txt"))


class DeviceConfigTest(unittest.TestCase):
    def test_bad_values_cannot_break_the_agent(self):
        config = settings.DeviceConfig()
        self.assertEqual(config.update({"polling_rate": "fast", "heartbeat_interval": None}), {})
        self.assertEqual(config.update({"polling_rate": True, "max_output_chars": float("nan")}), {})
        self.assertEqual(
            config.update({"polling_rate": 0, "heartbeat_interval": 10**9}),
            {"polling_rate": 1, "heartbeat_interval": 3600},
        )
        self.assertEqual(config.update({"polling_rate": 1}), {})
        self.assertEqual(config.update(None), {})


if __name__ == "__main__":
    unittest.main()
