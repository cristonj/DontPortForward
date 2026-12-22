import os
import unittest
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock

from dpf import retry
from dpf.files import FileSyncer


class Blob:
    def __init__(self, name, content=b"new", modified=2_000_000_000, fails=False):
        self.name = f"agents/pi/shared/{name}"
        self.updated = datetime.fromtimestamp(modified, timezone.utc)
        self.content, self.fails, self.downloads = content, fails, 0

    def download_to_filename(self, path):
        self.downloads += 1
        Path(path).write_bytes(self.content[:1] if self.fails else self.content)
        if self.fails:
            raise ConnectionError("dropped")


class FileSyncTest(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.shared, self.state = Path(folder.name, "shared"), Path(folder.name, ".sync")
        self.syncer = self.new_syncer()
        patch = mock.patch.object(retry, "_interruptible_sleep", return_value=True)
        patch.start()
        self.addCleanup(patch.stop)

    def new_syncer(self):
        return FileSyncer("pi", self.shared, self.state)

    def names(self):
        return {p.name for p in self.shared.iterdir()}

    def test_downloads_new_files_once(self):
        blob = Blob("main.py")
        self.syncer.sync([blob])
        self.syncer.sync([blob])
        self.assertEqual((self.shared / "main.py").read_bytes(), b"new")
        self.assertEqual(blob.downloads, 1)

    def test_newer_local_edits_win(self):
        (self.shared / "main.py").write_text("mine")
        self.syncer.sync([Blob("main.py", modified=1_000)])
        self.assertEqual((self.shared / "main.py").read_text(), "mine")

    def test_dropped_download_keeps_the_working_file(self):
        target = self.shared / "main.py"
        target.write_text("works")
        os.utime(target, (1_000, 1_000))
        self.syncer.sync([Blob("main.py", fails=True)])
        self.assertEqual(target.read_text(), "works")
        self.assertEqual(self.names(), {"main.py"})

    def test_deletes_only_files_that_came_from_storage(self):
        self.syncer.sync([Blob("a.py"), Blob("b.py")])
        (self.shared / "local.log").write_text("mine")
        (self.shared / "models").mkdir()
        self.syncer.sync([Blob("a.py")])
        self.assertEqual(self.names(), {"a.py", "local.log", "models"})

    def test_first_run_after_an_upgrade_deletes_nothing(self):
        for name in ("main.py", ".env", "firebase-credentials.json", "best.pt"):
            (self.shared / name).write_text("mine")
        self.syncer.sync([Blob("main.py", modified=1_000)])
        self.assertEqual(self.names(), {"main.py", ".env", "firebase-credentials.json", "best.pt"})

    def test_remembers_synced_files_across_restarts(self):
        self.syncer.sync([Blob("a.py"), Blob("b.py")])
        self.new_syncer().sync([Blob("b.py")])
        self.assertEqual(self.names(), {"b.py"})

    def test_folder_with_the_same_name_is_left_alone(self):
        (self.shared / "models").mkdir()
        self.syncer.sync([Blob("models")])
        self.assertTrue((self.shared / "models").is_dir())

    @unittest.skipIf(os.name == "nt", "file modes")
    def test_update_keeps_the_file_mode(self):
        target = self.shared / "run.sh"
        target.write_text("old")
        target.chmod(0o755)
        os.utime(target, (1_000, 1_000))
        self.syncer.sync([Blob("run.sh")])
        self.assertEqual(target.read_bytes(), b"new")
        self.assertEqual(target.stat().st_mode & 0o777, 0o755)

    def test_change_during_a_pass_causes_another(self):
        passes = []

        def list_blobs(prefix):
            passes.append(prefix)
            if len(passes) == 1:
                self.syncer.sync_soon()
            else:
                self.syncer.stop()
            return []

        with mock.patch("dpf.files.storage.bucket", return_value=mock.Mock(list_blobs=list_blobs)):
            self.syncer.start()
            self.syncer.join(10)
        self.assertEqual(len(passes), 2)


if __name__ == "__main__":
    unittest.main()
