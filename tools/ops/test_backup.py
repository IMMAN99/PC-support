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
        for f in bin_.iterdir(): f.chmod(0o755)
        self.dest = self.tmp / "backups"; self.dest.mkdir()
        docs = self.tmp / "storage" / "private"; docs.mkdir(parents=True); (docs / "a.jpg").write_text("x")
        self.env = {**os.environ, "PATH": f"{bin_}:{os.environ['PATH']}", "POSHTIBAN_BACKUP_DIR": str(self.dest),
                    "POSHTIBAN_DOCS": str(docs)}
        self.env.pop("POSHTIBAN_OFFSITE", None); self.env.pop("POSHTIBAN_KEEP_DAYS", None)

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
        r = self.run_script(POSHTIBAN_OFFSITE=str(base))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(sorted(p.name for p in off.iterdir()), sorted(p.name for p in self.dest.iterdir()))
        self.assertNotIn("db-old.dump", [p.name for p in off.iterdir()])
        self.assertEqual(len(list(off.iterdir())), 2)
        self.assertTrue(keep.exists())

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

    def test_failed_dump_still_prunes_everywhere(self):
        base = self.tmp / "offsite"; off = base / "poshtiban-backups"; off.mkdir(parents=True)
        self.old_file(self.dest); self.old_file(off)
        (self.tmp / "bin" / "pg_dump").write_text("#!/bin/sh\nexit 1\n")
        r = self.run_script(POSHTIBAN_OFFSITE=str(base))
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(list(self.dest.iterdir()), [])          # old copy pruned, no partial dump left
        self.assertEqual(list(off.iterdir()), [])                # and the off-site copy followed

    def test_offsite_failure_exits_nonzero(self):
        r = self.run_script(POSHTIBAN_OFFSITE="/nonexistent/dir/deeper/")
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(len(list(self.dest.iterdir())), 2)   # the local backup is still written


if __name__ == "__main__":
    unittest.main()
