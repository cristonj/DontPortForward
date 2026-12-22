"""The contract with every client that queues commands, including other projects.

docs/protocol.md describes it. PiCam reads and writes these fields directly.
"""

import os
import sys
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock

from dpf import executor
from dpf.executor import MAX_BUFFER_BYTES, MAX_STREAM_BYTES, CommandExecutor, OutputBuffer, truncate
from dpf.settings import AGENT_DIR, DeviceConfig

from .fake_firestore import FakeFirestore

PY = f'"{sys.executable}"'
POSIX = os.name != "nt"


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    stat = Path(f"/proc/{pid}/stat")
    # A zombie has ended and only waits to be collected.
    return not stat.exists() or stat.read_text().rsplit(")", 1)[1].split()[0] != "Z"


class CommandTest(unittest.TestCase):
    def setUp(self):
        self.db = FakeFirestore()
        self.device = self.db.collection("devices").document("pi")
        self.config = DeviceConfig()
        self.restarts, self.later = [], []
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.tmp = Path(folder.name)

    def queue(self, start=True, **data):
        ref = self.device.collection("commands").document(f"cmd{len(self.device.collection('commands').docs)}")
        ref.set({"type": "shell", "status": "pending", **data})
        command = CommandExecutor(
            ref.id, ref.data, self.device, self.config, lambda: self.restarts.append(1), lambda *a: self.later.append(a)
        )
        self.addCleanup(lambda: command.is_alive() and (command.interrupt(), command.join(10)))
        if start:
            command.start()
        return ref, command

    def script(self, body):
        path = self.tmp / f"script{len(list(self.tmp.iterdir()))}.py"
        path.write_text(body, encoding="utf-8")
        return f'{PY} "{path}"'

    def finished(self, ref, timeout=20):
        return ref.wait_for(lambda d: d["status"] in ("completed", "cancelled"), timeout)

    def test_reports_output_error_and_exit_code(self):
        ref, _ = self.queue(command=self.script("import sys; print('hi'); print('no', file=sys.stderr); sys.exit(3)"))
        result = self.finished(ref)
        self.assertEqual(result["status"], "completed")
        self.assertEqual(result["output"], "hi\n")
        self.assertEqual(result["error"], "no\n")
        self.assertEqual(result["return_code"], 3)
        self.assertEqual((result["output_lines"], result["error_lines"]), (1, 1))
        self.assertLessEqual({"completed_at", "last_activity"}, set(result))

    def test_long_command_is_marked_processing(self):
        ref, _ = self.queue(command=self.script("import time; time.sleep(1)"))
        self.assertIn("started_at", self.finished(ref))
        self.assertEqual([c["status"] for c in ref.history if "status" in c], ["pending", "processing", "completed"])

    def test_quick_command_is_written_once(self):
        with mock.patch.object(executor, "CLAIM_AFTER_S", 20):
            ref, _ = self.queue(command=self.script("print('ok')"))
            self.finished(ref)
        self.assertEqual([c["status"] for c in ref.history], ["pending", "completed"])
        self.assertFalse(ref.watchers)

    def test_runs_in_the_agent_folder(self):
        ref, _ = self.queue(command=self.script("import os; print(os.getcwd())"))
        self.assertEqual(Path(self.finished(ref)["output"].strip()), AGENT_DIR)

    def test_environment_is_inherited_without_new_credentials(self):
        # PiCam picks its own Firebase project. It must not find ours here.
        ref, _ = self.queue(command=self.script("import os; print(sorted(set(os.environ)))"))
        names = set(eval(self.finished(ref)["output"]))
        self.assertLessEqual(
            names - set(os.environ), {"PYTHONUNBUFFERED", "LC_CTYPE", "PWD", "SHLVL", "_", "OLDPWD", "PROMPT"}
        )

    def test_missing_type_means_shell(self):
        ref, command = self.queue(start=False, command=self.script("print('ok')"))
        del command.cmd_data["type"]
        command.start()
        self.assertEqual(self.finished(ref)["output"], "ok\n")

    def test_output_request_answers_while_running(self):
        ref, _ = self.queue(command=self.script("import time; print('ready'); time.sleep(30)"))
        ref.wait_for(lambda d: d["status"] == "processing")
        deadline = time.monotonic() + 10
        for attempt in range(100):
            ref.update({"output_request": {"seconds": 10, "request_id": f"r{attempt}"}})
            self.assertNotIn("output_request", ref.data)
            if ref.data["output"] or time.monotonic() > deadline:
                break
            time.sleep(0.1)
        self.assertEqual(ref.data["output"], "ready\n")
        self.assertEqual(ref.data["error"], "")
        self.assertEqual(ref.data["status"], "processing")

    def test_output_request_can_limit_what_is_sent(self):
        ref, command = self.queue(command=self.script("import time; print('x' * 5000 + 'end'); time.sleep(30)"))
        ref.wait_for(lambda d: d["status"] == "processing" and command.stdout.total)
        ref.update({"output_request": {"seconds": 60, "request_id": "a", "max_chars": 5}})
        self.assertEqual(ref.data["output"], "... (truncated)\nxend\n")

    def test_unchanged_output_is_not_sent_again(self):
        ref, command = self.queue(command=self.script("import time; print('same'); time.sleep(30)"))
        ref.wait_for(lambda d: d["status"] == "processing" and command.stdout.total)
        sent = []
        for request_id in ("a", "b"):
            ref.update({"output_request": {"seconds": 60, "request_id": request_id}})
            sent.append("output" in ref.history[-1])
            self.assertNotIn("output_request", ref.data)
        self.assertEqual(sent, [True, False])
        self.assertEqual(ref.data["output"], "same\n")

    def test_late_output_request_keeps_the_full_output(self):
        ref, command = self.queue(command=self.script("print('all of it')"))
        self.finished(ref)
        command._answer_output_request({"seconds": 0, "request_id": "late"})
        self.assertEqual(ref.data["output"], "all of it\n")

    def test_kill_signal_cancels(self):
        ref, command = self.queue(command=self.script("import time; print('up'); time.sleep(60)"))
        ref.wait_for(lambda _: command.stdout.total)
        ref.update({"kill_signal": True})
        result = self.finished(ref)
        self.assertEqual(result["status"], "cancelled")
        self.assertEqual(result["output"], "up\n")

    @unittest.skipUnless(POSIX, "process groups")
    def test_kill_stops_children_of_the_shell(self):
        # One write for each line, or the two children can mix theirs.
        child = self.script("import os, time; os.write(1, b'%d\\n' % os.getpid()); time.sleep(60)")
        ref, command = self.queue(command=f"{child} & {child}; true")
        ref.wait_for(lambda _: command.stdout.total == 2)
        pids = [int(p) for p in command.stdout.text().split()]
        self.assertTrue(all(map(alive, pids)))
        ref.update({"kill_signal": True})
        self.finished(ref)
        self.assertFalse(any(map(alive, pids)))

    @unittest.skipUnless(POSIX, "process groups")
    def test_kill_forces_a_command_that_ignores_sigterm(self):
        body = "import os, signal, time; signal.signal(15, signal.SIG_IGN); print(os.getpid(), flush=True)\n"
        ref, command = self.queue(command=self.script(body + "while True: time.sleep(1)"))
        ref.wait_for(lambda _: command.stdout.total)
        with (
            mock.patch.object(executor, "KILL_GRACE_S", 0.3),
            mock.patch.object(executor.ProcessTree.stop, "__defaults__", (0.3,)),
        ):
            ref.update({"kill_signal": True})
            self.finished(ref)
        self.assertFalse(alive(int(command.stdout.text())))

    @unittest.skipUnless(POSIX, "nohup")
    def test_background_process_survives_its_command(self):
        # People start servers this way from the console.
        child = self.script("import os, time; print(os.getpid(), flush=True); time.sleep(60)")
        pid_file = self.tmp / "pid"
        ref, _ = self.queue(command=f"nohup {child} > '{pid_file}' 2>/dev/null & sleep 1")
        self.assertEqual(self.finished(ref)["status"], "completed")
        pid = int(pid_file.read_text())
        self.assertTrue(alive(pid))
        os.kill(pid, 9)

    def test_undecodable_output_does_not_stall_the_command(self):
        ref, _ = self.queue(
            command=self.script("import sys; sys.stdout.buffer.write(b'\\xff\\xfe\\n' + b'x' * 300000 + b'\\nend\\n')")
        )
        self.assertTrue(self.finished(ref)["output"].endswith("end\n"))

    def test_command_waiting_for_input_ends(self):
        ref, _ = self.queue(command=self.script("import sys; print(repr(sys.stdin.read()))"))
        self.assertEqual(self.finished(ref)["output"], "''\n")

    def test_restart_is_acknowledged_first(self):
        ref, _ = self.queue(type="restart", command="restart")
        self.finished(ref).get("output")
        self.assertEqual(ref.data["output"], "Agent restarting...")
        deadline = time.monotonic() + 5
        while not self.restarts and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertEqual(self.restarts, [1])

    def test_reboot_uses_the_system_and_reports_refusal(self):
        with mock.patch("dpf.system.reboot", side_effect=OSError("not allowed")) as reboot:
            ref, _ = self.queue(type="reboot", command="Reboot device")
            ref.wait_for(lambda d: "not allowed" in d.get("error", ""))
        reboot.assert_called_once()

    def test_empty_command_reports_an_error(self):
        ref, _ = self.queue(command="")
        self.assertEqual(self.finished(ref)["error"], "No command string provided")

    def test_interrupted_command_stops_and_leaves_its_document_open(self):
        ref, command = self.queue(command=self.script("import time; print('up'); time.sleep(60)"))
        ref.wait_for(lambda d: d["status"] == "processing" and command.stdout.total)
        command.interrupt()
        command.join(10)
        self.assertFalse(command.is_alive() or command.running)
        self.assertEqual(ref.data["status"], "processing")

    def test_result_is_kept_when_the_network_drops(self):
        with mock.patch("dpf.executor.with_retry", side_effect=lambda f, **_: None):
            _, command = self.queue(command=self.script("print('kept')"))
            command.join(20)
        self.assertEqual(self.later[0][1]["output"], "kept\n")
        self.assertEqual(self.later[0][1]["status"], "completed")


class OutputBufferTest(unittest.TestCase):
    def setUp(self):
        self.now = 1000.0
        patch = mock.patch.object(executor.time, "monotonic", lambda: self.now)
        patch.start()
        self.addCleanup(patch.stop)
        self.buffer = OutputBuffer()

    def write(self, *parts, seconds=1.0):
        for part in parts:
            self.buffer.append(part)
            self.now += seconds

    def test_counts_lines_including_an_unfinished_one(self):
        self.assertEqual(self.buffer.total, 0)
        self.write(b"a\nb\n")
        self.assertEqual(self.buffer.total, 2)
        self.write(b"c")
        self.assertEqual(self.buffer.total, 3)

    def test_recent_output_starts_with_a_whole_line(self):
        self.write(b"old\nhal", b"f\nnew\n", b"newer\n")
        self.assertEqual(self.buffer.text(2.5), "new\nnewer\n")
        self.assertEqual(self.buffer.text(1.5), "newer\n")
        self.assertEqual(self.buffer.text(0.5), "")

    def test_memory_is_bounded_without_line_breaks(self):
        self.write(*[b"x" * 65_536] * 40)
        self.assertLessEqual(len(self.buffer.text()), MAX_BUFFER_BYTES)

    def test_progress_bars_keep_their_last_state(self):
        self.write(b"10%\r50%\r100%\r\ndone\r\n")
        self.assertEqual(self.buffer.text(), "100%\ndone\n")

    def test_characters_split_between_reads(self):
        euro = "€".encode()
        self.write(euro[:1], euro[1:] + b"\xff")
        with mock.patch.object(executor, "OUTPUT_ENCODING", "utf-8"):
            self.assertEqual(self.buffer.text(), "€\ufffd")


class TruncateTest(unittest.TestCase):
    def test_keeps_short_text(self):
        self.assertEqual(truncate("abc", 3), "abc")

    def test_keeps_the_end(self):
        self.assertEqual(truncate("abcdef", 3), "... (truncated)\ndef")

    def test_fits_a_firestore_document(self):
        self.assertLess(len(truncate("€" * 500_000, 500_000).encode()), MAX_STREAM_BYTES + 100)


if __name__ == "__main__":
    unittest.main()
