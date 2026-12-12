#!/usr/bin/env python3
"""One-time copy of the old Kestrel plugin's data into the Watcher plugin (the plugin was renamed in 2.0.0).

Scrypted treats `@nphil/watcher` as a new plugin with an empty data folder, so the visit history, every
setting (including the API key that Home Assistant holds), the saved pictures and the saved clips have to be
copied across. This script COPIES; it never changes or deletes anything of the old plugin, so the old plugin
can keep running and can be switched back on at any time.

What it copies (host paths; the defaults are Nitin's Unraid host, where Scrypted's /server/volume is
/mnt/nvme/appdata/scrypted and its /NVR is /mnt/endurancessd/NVR):

  <volume>/plugins/@nphil/kestrel/files/kestrel/kestrel.sqlite   ->  .../@nphil/watcher/files/watcher/watcher.sqlite
      A consistent snapshot taken with SQLite's backup API (safe while the old plugin runs). All settings,
      including the API key, live in this file. The absolute file paths stored in it are rewritten to the new folders.
  <volume>/plugins/@nphil/kestrel/files/kestrel/media/           ->  .../watcher/media/       (pictures and audio)
  <volume>/plugins/@nphil/kestrel/files/kestrel/people/          ->  .../watcher/people/      (if it exists)
  <nvr>/kestrel/clips/                                            ->  <nvr>/watcher/clips/     (saved clips)

Files are HARD-LINKED when source and destination share a disk (no extra space, and the old plugin's files
stay untouched); otherwise they are copied. Run it again to top up: files already there are skipped.
Not copied: the old plugin's `kestrel-pre-*.sqlite` safety copies (the old folder keeps them).

    python3 migrate-from-kestrel.py --dry-run        # what would happen
    python3 migrate-from-kestrel.py                  # copy (stop the NEW plugin first if it ever ran)
    python3 migrate-from-kestrel.py --replace-db     # redo the database snapshot over an earlier one

The paths stored in the database are the paths INSIDE the Scrypted container (/server/volume/..., /NVR/...),
which `--container-volume` and `--container-nvr` describe.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import sqlite3
import sys
import time
from pathlib import Path

OLD_DATA = "plugins/@nphil/kestrel/files/kestrel"
NEW_DATA = "plugins/@nphil/watcher/files/watcher"
OLD_DB = "kestrel.sqlite"
NEW_DB = "watcher.sqlite"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--volume", type=Path, default=Path("/mnt/nvme/appdata/scrypted"), help="host folder mounted at /server/volume")
    parser.add_argument("--nvr", type=Path, default=Path("/mnt/endurancessd/NVR"), help="host folder mounted at /NVR")
    parser.add_argument("--container-volume", default="/server/volume", help="where the Scrypted container sees --volume (the prefix stored in the database)")
    parser.add_argument("--container-nvr", default="/NVR", help="where the Scrypted container sees --nvr")
    parser.add_argument("--dry-run", action="store_true", help="report what would be copied and change nothing")
    parser.add_argument("--replace-db", action="store_true", help="replace an existing watcher.sqlite (the old one is kept beside it)")
    return parser.parse_args(argv)


class Plan:
    def __init__(self, args: argparse.Namespace) -> None:
        self.old_data = args.volume / OLD_DATA
        self.new_data = args.volume / NEW_DATA
        self.old_clips = args.nvr / "kestrel" / "clips"
        self.new_clips = args.nvr / "watcher" / "clips"
        cvol, cnvr = args.container_volume.rstrip("/"), args.container_nvr.rstrip("/")
        # (stored prefix of the old plugin, prefix in the new one), as the plugin saved them
        self.rewrites = [
            (f"{cvol}/{OLD_DATA}/", f"{cvol}/{NEW_DATA}/"),
            (f"{cnvr}/kestrel/clips/", f"{cnvr}/watcher/clips/"),
        ]


def sync_tree(source: Path, destination: Path, dry_run: bool) -> dict[str, int]:
    """Hard-link (or copy) every file of `source` into `destination`. Existing files of the same size are left alone."""
    stats = {"linked": 0, "copied": 0, "skipped": 0, "bytes": 0}
    if not source.is_dir():
        return stats
    for folder, _dirs, files in os.walk(source):
        target_dir = destination / Path(folder).relative_to(source)
        if not dry_run:
            target_dir.mkdir(parents=True, exist_ok=True)
        for name in files:
            if name.endswith(".part"):
                continue  # a clip that was still being written
            src, dst = Path(folder) / name, target_dir / name
            size = src.stat().st_size
            if dst.exists() and dst.stat().st_size == size:
                stats["skipped"] += 1
                continue
            stats["bytes"] += size
            if dry_run:
                stats["linked"] += 1
                continue
            try:
                os.link(src, dst)
                stats["linked"] += 1
            except OSError:  # another disk, or links not allowed: a real copy
                shutil.copy2(src, dst)
                stats["copied"] += 1
    return stats


def text_columns(db: sqlite3.Connection) -> list[tuple[str, str]]:
    columns: list[tuple[str, str]] = []
    for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall():
        for _cid, name, declared, *_rest in db.execute(f'PRAGMA table_info("{table}")').fetchall():
            if declared.upper() in ("TEXT", "") or "CHAR" in declared.upper() or "CLOB" in declared.upper():
                columns.append((table, name))
    return columns


def rewrite_paths(db: sqlite3.Connection, rewrites: list[tuple[str, str]]) -> int:
    changed = 0
    with db:
        for table, column in text_columns(db):
            for old, new in rewrites:
                cursor = db.execute(
                    f'UPDATE "{table}" SET "{column}" = replace("{column}", ?, ?) WHERE typeof("{column}") = \'text\' AND instr("{column}", ?) > 0',
                    (old, new, old),
                )
                changed += cursor.rowcount
    return changed


def remaining_old_paths(db: sqlite3.Connection, rewrites: list[tuple[str, str]]) -> int:
    total = 0
    for table, column in text_columns(db):
        for old, _new in rewrites:
            (count,) = db.execute(
                f'SELECT count(*) FROM "{table}" WHERE typeof("{column}") = \'text\' AND instr("{column}", ?) > 0', (old,)
            ).fetchone()
            total += count
    return total


def missing_files(db: sqlite3.Connection, plan: Plan, args: argparse.Namespace) -> tuple[int, int]:
    """How many stored picture/clip paths (as seen from the host) point at a file that is not there: (missing, checked)."""
    cvol, cnvr = args.container_volume.rstrip("/"), args.container_nvr.rstrip("/")
    host_roots = ((cvol + "/", args.volume), (cnvr + "/", args.nvr))
    missing = checked = 0
    for table, column in text_columns(db):
        if not column.endswith("_file"):
            continue
        for (value,) in db.execute(f'SELECT "{column}" FROM "{table}" WHERE "{column}" IS NOT NULL AND "{column}" != \'\''):
            for prefix, root in host_roots:
                if value.startswith(prefix):
                    checked += 1
                    if not (root / value[len(prefix):]).exists():
                        missing += 1
                    break
    return missing, checked


def snapshot_database(plan: Plan, args: argparse.Namespace) -> None:
    source_path, target_path = plan.old_data / OLD_DB, plan.new_data / NEW_DB
    if not source_path.is_file():
        raise SystemExit(f"The old database {source_path} does not exist: nothing to migrate (wrong --volume?)")
    if (target_path.exists() or Path(f"{target_path}-wal").exists()) and not args.replace_db:
        raise SystemExit(
            f"{target_path} already exists. Stop the Watcher plugin (disable it in Scrypted) and run again with --replace-db "
            "to replace it with a fresh copy of the old data. Nothing was changed."
        )
    plan.new_data.mkdir(parents=True, exist_ok=True)
    temp = plan.new_data / f"{NEW_DB}.migrating"
    temp.unlink(missing_ok=True)
    source = sqlite3.connect(f"file:{source_path}?mode=ro", uri=True)
    destination = sqlite3.connect(temp)
    try:
        source.backup(destination)  # a consistent snapshot, even while the old plugin writes
        rewritten = rewrite_paths(destination, plan.rewrites)
        if (result := destination.execute("PRAGMA integrity_check").fetchone()[0]) != "ok":
            raise SystemExit(f"The copied database failed its integrity check: {result}")
        leftovers = remaining_old_paths(destination, plan.rewrites)
        if leftovers:
            raise SystemExit(f"{leftovers} stored paths still point into the old folders; the copy was not used.")
        destination.execute("PRAGMA journal_mode=DELETE")
        key = destination.execute("SELECT value FROM settings WHERE key='apiKey'").fetchone()
        tables = {
            name: destination.execute(f'SELECT count(*) FROM "{name}"').fetchone()[0]
            for (name,) in destination.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall()
        }
        missing, checked = missing_files(destination, plan, args)
    finally:
        destination.close()
        source.close()
    if target_path.exists():
        shutil.move(target_path, plan.new_data / f"{NEW_DB}.before-migration-{int(time.time())}")
    Path(f"{target_path}-wal").unlink(missing_ok=True)
    Path(f"{target_path}-shm").unlink(missing_ok=True)
    os.replace(temp, target_path)
    print(f"database: copied {sum(tables.values())} rows in {len(tables)} tables; rewrote {rewritten} stored paths")
    print("  rows: " + ", ".join(f"{name}={count}" for name, count in sorted(tables.items()) if count))
    print(f"  API key: {'present, fingerprint ' + hashlib.sha256(key[0].encode()).hexdigest()[:10] if key else 'MISSING'}")
    print(f"  stored picture/clip paths whose file is not there yet: {missing} of {checked}")


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    plan = Plan(args)
    if not (plan.old_data / OLD_DB).is_file():
        print(f"The old database {plan.old_data / OLD_DB} does not exist (wrong --volume?)", file=sys.stderr)
        return 2
    print(("DRY RUN - nothing is changed\n" if args.dry_run else "") + f"from {plan.old_data}\n  to {plan.new_data}")
    for label, source, destination in (
        ("media", plan.old_data / "media", plan.new_data / "media"),
        ("people", plan.old_data / "people", plan.new_data / "people"),
        ("clips", plan.old_clips, plan.new_clips),
    ):
        stats = sync_tree(source, destination, args.dry_run)
        verb = "would add" if args.dry_run else "added"
        print(f"{label}: {verb} {stats['linked'] + stats['copied']} files ({stats['bytes'] / 1e6:.1f} MB, {stats['copied']} real copies, rest hard links), {stats['skipped']} already there")
    if args.dry_run:
        return 0
    # The database goes last, so every file it names has been linked by then (the check below counts any that are not).
    snapshot_database(plan, args)
    print("done. The old plugin was not touched.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
