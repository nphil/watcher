"""The one-time copy of the old Kestrel plugin's data into the Watcher plugin (scrypted-plugin/scripts/migrate-from-kestrel.py).

Builds a small fake Scrypted volume and NVR disk (a live-looking WAL database, pictures, clips), runs the real script on it,
and checks what Nitin's migration depends on: settings and the API key arrive, stored paths point at the new folders,
the files are there without a second copy on disk, and the old plugin's data is untouched.
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scrypted-plugin" / "scripts" / "migrate-from-kestrel.py"
spec = importlib.util.spec_from_file_location("migrate_from_kestrel", SCRIPT)
migrate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migrate)

OLD_STORED = "/server/volume/plugins/@nphil/kestrel/files/kestrel"
NEW_STORED = "/server/volume/plugins/@nphil/watcher/files/watcher"


class MigrateFromKestrelTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        self.volume, self.nvr = root / "volume", root / "nvr"
        self.old = self.volume / migrate.OLD_DATA
        (self.old / "media" / "snap").mkdir(parents=True)
        (self.old / "media" / "crop").mkdir()
        (self.nvr / "kestrel" / "clips" / "104").mkdir(parents=True)
        (self.old / "media" / "snap" / "v1.jpg").write_bytes(b"snapshot")
        (self.old / "media" / "crop" / "v1.jpg").write_bytes(b"crop")
        (self.nvr / "kestrel" / "clips" / "104" / "v1.mp4").write_bytes(b"clip" * 100)
        (self.nvr / "kestrel" / "clips" / "104" / "v2.mp4.part").write_bytes(b"half written")
        self.db = sqlite3.connect(self.old / "kestrel.sqlite")
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript(
            """
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE visits (id TEXT PRIMARY KEY, species TEXT, snapshot_file TEXT, crop_file TEXT, clip_file TEXT, audio_file TEXT, data TEXT, started_at INTEGER);
            CREATE TABLE corrections (visit_id TEXT, crop_file TEXT, snapshot_file TEXT);
            """
        )
        self.db.executemany("INSERT INTO settings VALUES (?,?)", [("apiKey", "secret-key-value"), ("cooldownMinutes", "10"), ("cameras", '["88","104"]')])
        self.db.execute(
            "INSERT INTO visits VALUES ('v1','Blue Jay',?,?,?,NULL,?,1)",
            (f"{OLD_STORED}/media/snap/v1.jpg", f"{OLD_STORED}/media/crop/v1.jpg", "/NVR/kestrel/clips/104/v1.mp4", '{"note":"kept as is"}'),
        )
        self.db.execute("INSERT INTO visits VALUES ('v2','Heard only',NULL,NULL,NULL,NULL,'{}',2)")
        self.db.execute("INSERT INTO corrections VALUES ('v1',?,?)", (f"{OLD_STORED}/media/crop/v1.jpg", f"{OLD_STORED}/media/snap/v1.jpg"))
        self.db.commit()  # left open, like the old plugin: the data is in the WAL, not yet in the main file

    def run_script(self, *extra: str) -> tuple[int, str]:
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = migrate.main(["--volume", str(self.volume), "--nvr", str(self.nvr), *extra])
        return code, out.getvalue()

    @property
    def new(self) -> Path:
        return self.volume / migrate.NEW_DATA

    def new_db(self) -> sqlite3.Connection:
        return sqlite3.connect(self.new / "watcher.sqlite")

    def test_copy_keeps_settings_key_and_points_paths_at_the_new_folders(self) -> None:
        code, output = self.run_script()
        self.assertEqual(code, 0)
        db = self.new_db()
        settings = dict(db.execute("SELECT key, value FROM settings"))
        self.assertEqual(settings, {"apiKey": "secret-key-value", "cooldownMinutes": "10", "cameras": '["88","104"]'})
        row = db.execute("SELECT snapshot_file, crop_file, clip_file, audio_file, data FROM visits WHERE id='v1'").fetchone()
        self.assertEqual(
            row,
            (f"{NEW_STORED}/media/snap/v1.jpg", f"{NEW_STORED}/media/crop/v1.jpg", "/NVR/watcher/clips/104/v1.mp4", None, '{"note":"kept as is"}'),
        )
        self.assertEqual(db.execute("SELECT crop_file, snapshot_file FROM corrections").fetchone(), (f"{NEW_STORED}/media/crop/v1.jpg", f"{NEW_STORED}/media/snap/v1.jpg"))
        self.assertEqual(db.execute("SELECT count(*) FROM visits").fetchone()[0], 2)  # including the row only in the old WAL
        self.assertIn("stored picture/clip paths whose file is not there yet: 0 of 5", output)
        self.assertNotIn("secret-key-value", output)  # the key is never printed

    def test_files_are_linked_not_duplicated_and_the_old_ones_stay(self) -> None:
        self.run_script()
        old_snap = self.old / "media" / "snap" / "v1.jpg"
        new_snap = self.new / "media" / "snap" / "v1.jpg"
        self.assertEqual(new_snap.read_bytes(), b"snapshot")
        self.assertEqual(os.stat(old_snap).st_ino, os.stat(new_snap).st_ino)
        self.assertEqual((self.nvr / "watcher" / "clips" / "104" / "v1.mp4").read_bytes(), b"clip" * 100)
        self.assertFalse((self.nvr / "watcher" / "clips" / "104" / "v2.mp4.part").exists())
        # the old plugin's data is exactly as it was
        self.assertTrue(old_snap.exists() and (self.nvr / "kestrel" / "clips" / "104" / "v1.mp4").exists())
        old = sqlite3.connect(self.old / "kestrel.sqlite")
        self.assertTrue(old.execute("SELECT clip_file FROM visits WHERE id='v1'").fetchone()[0].startswith("/NVR/kestrel/"))

    def test_dry_run_changes_nothing(self) -> None:
        code, output = self.run_script("--dry-run")
        self.assertEqual(code, 0)
        self.assertIn("DRY RUN", output)
        self.assertFalse((self.volume / "plugins" / "@nphil" / "watcher").exists())
        self.assertFalse((self.nvr / "watcher").exists())

    def test_an_existing_new_database_is_never_overwritten_without_the_flag(self) -> None:
        self.run_script()
        new = self.new_db()
        new.execute("INSERT INTO settings VALUES ('changedInWatcher', '1')")
        new.commit()
        new.close()
        with self.assertRaises(SystemExit) as refused, contextlib.redirect_stdout(io.StringIO()):
            self.run_script()
        self.assertIn("already exists", str(refused.exception))
        self.assertEqual(self.new_db().execute("SELECT value FROM settings WHERE key='changedInWatcher'").fetchone()[0], "1")

        self.run_script("--replace-db")
        self.assertIsNone(self.new_db().execute("SELECT value FROM settings WHERE key='changedInWatcher'").fetchone())
        self.assertEqual(len(list(self.new.glob("watcher.sqlite.before-migration-*"))), 1)  # the replaced copy is kept

    def test_running_again_tops_up_files_and_is_otherwise_quiet(self) -> None:
        self.run_script()
        (self.nvr / "kestrel" / "clips" / "104" / "v3.mp4").write_bytes(b"new clip")
        _, output = self.run_script("--replace-db")
        self.assertIn("clips: added 1 files", output)
        self.assertEqual((self.nvr / "watcher" / "clips" / "104" / "v3.mp4").read_bytes(), b"new clip")


if __name__ == "__main__":
    unittest.main()
