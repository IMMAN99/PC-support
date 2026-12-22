"""deploy/backup.sh: backups are kept at most 14 days, on the server and on the off-site copy.
Runs the real script with stub `sudo` and `pg_dump` on PATH, so no database or root is needed."""
import os, subprocess, tempfile, time, unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "deploy" / "backup.sh"


class BackupScript(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        bin_ = self.tmp / "bin"; bin_.mkdir()
        (bin_ / "sudo").write_text('#!/bin/sh\nshift 2\nexec "$@"\n')        # drops "-u postgres"
        (bin_ / "pg_dump").write_text("#!/bin/sh\necho dump\n")
        # age stub: `age -r RECIPIENT -o OUT IN` writes a marker plus the recipient instead of the content
        (bin_ / "age").write_text('#!/bin/sh\nr=$2; out=$4\nprintf "AGE-ENCRYPTED for %s\\n" "$r" > "$out"\n')
        self.pings = self.tmp / "pings"
        (bin_ / "curl").write_text(f'#!/bin/sh\necho "$@" >> "{self.pings}"\n')
        for f in bin_.iterdir(): f.chmod(0o755)
        self.dest = self.tmp / "backups"; self.dest.mkdir()
        docs = self.tmp / "storage" / "private"; docs.mkdir(parents=True); (docs / "a.jpg").write_text("x")
        self.env = {**os.environ, "PATH": f"{bin_}:{os.environ['PATH']}", "POSHTIBAN_BACKUP_DIR": str(self.dest),
                    "POSHTIBAN_DOCS": str(docs)}
        for k in ("POSHTIBAN_OFFSITE", "POSHTIBAN_KEEP_DAYS", "POSHTIBAN_BACKUP_AGE_RECIPIENT", "POSHTIBAN_BACKUP_PING"): self.env.pop(k, None)
        self.recipient = {"POSHTIBAN_BACKUP_AGE_RECIPIENT": "age1testrecipient"}

    def run_script(self, **extra):
        return subprocess.run(["bash", str(SCRIPT)], env={**self.env, **extra}, capture_output=True, text=True)

    def old_file(self, folder, name="db-old.dump", days=20):
        f = folder / name; f.write_text("old"); t = time.time() - days * 86400; os.utime(f, (t, t)); return f

    def test_keep_days_capped(self):
        r = self.run_script(POSHTIBAN_KEEP_DAYS="15")
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("14", r.stdout + r.stderr)
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_no_offsite_unchanged(self):
        self.old_file(self.dest)
        r = self.run_script()
        self.assertEqual(r.returncode, 0, r.stderr)
        names = sorted(p.name for p in self.dest.iterdir())
        self.assertNotIn("db-old.dump", names)
        self.assertEqual([n.split("-")[0] for n in names], ["db", "docs"])

    def test_offsite_mirror_prunes(self):
        base = self.tmp / "offsite"; base.mkdir(); off = base / "poshtiban-backups"; off.mkdir()
        keep = base / "authorized_keys"; keep.write_text("k")          # anything beside the subfolder is never touched
        self.old_file(self.dest); self.old_file(off)
        r = self.run_script(POSHTIBAN_OFFSITE=str(base), **self.recipient)
        self.assertEqual(r.returncode, 0, r.stderr)
        names = sorted(p.name for p in off.iterdir())
        self.assertEqual(len(names), 2)
        self.assertTrue(all(n.endswith(".age") for n in names), names)   # only encrypted copies leave the server
        self.assertNotIn("db-old.dump", names)
        self.assertNotIn("db-old.dump.age", names)
        for p in off.iterdir(): self.assertIn("AGE-ENCRYPTED for age1testrecipient", p.read_text())
        self.assertTrue(keep.exists())

    def test_offsite_without_recipient_sends_nothing(self):
        base = self.tmp / "offsite"; base.mkdir()
        r = self.run_script(POSHTIBAN_OFFSITE=str(base))
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("POSHTIBAN_BACKUP_AGE_RECIPIENT", r.stderr)
        self.assertEqual(list(base.iterdir()), [])                       # nothing mirrored, no plaintext
        self.assertEqual(sorted(p.name.split("-")[0] for p in self.dest.iterdir()), ["db", "docs"])   # local backup completed

    def test_keep_days_octal_looking(self):
        r = self.run_script(POSHTIBAN_KEEP_DAYS="015")
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(self.run_script(POSHTIBAN_KEEP_DAYS="09").returncode, 0)

    def test_prunes_after_14_days_not_15(self):
        self.old_file(self.dest, "db-old.dump", days=14.5); self.old_file(self.dest, "docs-young.tar.gz", days=13.5)
        r = self.run_script()
        self.assertEqual(r.returncode, 0, r.stderr)
        names = [p.name for p in self.dest.iterdir()]
        self.assertNotIn("db-old.dump", names)
        self.assertIn("docs-young.tar.gz", names)

    def test_success_prunes_every_old_copy_and_keeps_the_new_and_young_ones(self):
        olds = [self.old_file(self.dest, n, days=20) for n in ("db-old.dump", "docs-old.tar.gz", "db-old.dump.age", "docs-old.tar.gz.age")]
        young = self.old_file(self.dest, "db-young.dump", days=2)
        r = self.run_script()
        self.assertEqual(r.returncode, 0, r.stderr)
        for f in olds: self.assertFalse(f.exists(), f.name)
        self.assertTrue(young.exists())
        self.assertEqual(len([p for p in self.dest.iterdir() if p.name.endswith(".dump") or p.name.endswith(".tar.gz")]), 3)   # young + this run's two

    def test_failing_prune_says_so_and_exits_nonzero(self):
        (self.tmp / "bin" / "find").write_text("#!/bin/sh\nexit 1\n")
        (self.tmp / "bin" / "find").chmod(0o755)
        r = self.run_script()
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("pruning old backups FAILED", r.stderr)
        self.assertEqual(sorted(p.name.split("-")[0] for p in self.dest.iterdir()), ["db", "docs"])   # the new backup itself is kept

    def test_failed_dump_keeps_old_copies_and_says_so(self):
        base = self.tmp / "offsite"; off = base / "poshtiban-backups"; off.mkdir(parents=True)
        old = self.old_file(self.dest); oldoff = self.old_file(off)
        (self.tmp / "bin" / "pg_dump").write_text("#!/bin/sh\nexit 1\n")
        r = self.run_script(POSHTIBAN_OFFSITE=str(base), **self.recipient)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("backup FAILED", r.stderr)
        self.assertEqual(list(self.dest.iterdir()), [old])      # old copy kept (F-07), no partial dump left
        self.assertEqual(list(off.iterdir()), [oldoff])          # and the off-site copy was not touched

    def test_failed_archive_keeps_old_copies_and_removes_the_new_dump(self):
        old = self.old_file(self.dest)
        r = self.run_script(POSHTIBAN_DOCS=str(self.tmp / "missing" / "private"))
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("backup FAILED", r.stderr)
        self.assertEqual(list(self.dest.iterdir()), [old])

    def test_empty_dump_counts_as_failure(self):
        old = self.old_file(self.dest)
        (self.tmp / "bin" / "pg_dump").write_text("#!/bin/sh\nexit 0\n")
        r = self.run_script()
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(list(self.dest.iterdir()), [old])

    def test_failing_age_sends_nothing_and_leaves_no_partial_file(self):
        base = self.tmp / "offsite"; base.mkdir()
        (self.tmp / "bin" / "age").write_text('#!/bin/sh\necho partial > "$4"\nexit 1\n')   # writes a half file, then fails
        r = self.run_script(POSHTIBAN_OFFSITE=str(base), **self.recipient)
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(list(base.iterdir()), [])
        self.assertEqual([p.name for p in (self.dest / "offsite").iterdir()], [], "no partial .age counts as done")
        self.assertEqual(sorted(p.name.split("-")[0] for p in self.dest.iterdir() if p.is_file()), ["db", "docs"])
        (self.tmp / "bin" / "age").write_text('#!/bin/sh\nprintf "AGE-ENCRYPTED for %s\\n" "$2" > "$4"\n')
        r = self.run_script(POSHTIBAN_OFFSITE=str(base), **self.recipient)
        self.assertEqual(r.returncode, 0, r.stderr)
        mirrored = list((base / "poshtiban-backups").iterdir())
        self.assertIn(len(mirrored), (2, 4))   # 4 when the two runs fall in different seconds
        for p in mirrored: self.assertIn("AGE-ENCRYPTED", p.read_text())

    def test_offsite_failure_exits_nonzero(self):
        r = self.run_script(POSHTIBAN_OFFSITE="/nonexistent/dir/deeper/", **self.recipient)
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(len([p for p in self.dest.iterdir() if p.is_file()]), 2)   # the local backup is still written

    # The monitor alerts when the ping stops, so it must come only from a run where everything worked.
    def test_ping_after_a_fully_good_run_only(self):
        ping = {"POSHTIBAN_BACKUP_PING": "https://monitor.example/abc"}
        self.assertEqual(self.run_script().returncode, 0)
        self.assertFalse(self.pings.exists(), "no address set: nothing is called")
        self.assertNotEqual(self.run_script(POSHTIBAN_OFFSITE="/nonexistent/dir/deeper/", **self.recipient, **ping).returncode, 0)
        self.assertFalse(self.pings.exists(), "the off-site copy failed")
        self.assertEqual(self.run_script(**ping).returncode, 0)
        self.assertEqual(self.pings.read_text().split()[-1], "https://monitor.example/abc")
        self.assertEqual(len(self.pings.read_text().splitlines()), 1)
        (self.tmp / "bin" / "pg_dump").write_text("#!/bin/sh\nexit 1\n")
        self.assertNotEqual(self.run_script(**ping).returncode, 0)
        self.assertEqual(len(self.pings.read_text().splitlines()), 1, "the dump failed")

    def test_unreachable_monitor_does_not_fail_the_backup(self):
        (self.tmp / "bin" / "curl").write_text("#!/bin/sh\nexit 7\n")
        r = self.run_script(POSHTIBAN_BACKUP_PING="https://monitor.example/abc")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("monitor", r.stderr)


if __name__ == "__main__":
    unittest.main()
