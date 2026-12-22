"""deploy/restore.sh: argument handling, private work folder, .age files are decrypted first.
Runs the real script with stub `sudo`, `createdb`, `pg_restore` and `age` on PATH, so no database or root is needed."""
import os, re, stat, subprocess, tarfile, tempfile, unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "deploy" / "restore.sh"


class RestoreScript(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        bin_ = self.tmp / "bin"; bin_.mkdir()
        self.log = self.tmp / "calls.log"
        (bin_ / "sudo").write_text('#!/bin/sh\nshift 2\nexec "$@"\n')                       # drops "-u postgres"
        (bin_ / "createdb").write_text(f'#!/bin/sh\necho "createdb $@" >> {self.log}\n')
        (bin_ / "pg_restore").write_text(f'#!/bin/sh\necho "pg_restore $@ <$(cat)" >> {self.log}\n')
        (bin_ / "psql").write_text(f'#!/bin/sh\necho "psql $@ <$(cat)" >> {self.log}\n')
        # age stub: `age -d -i KEY -o OUT IN` copies IN to OUT and records the key path
        (bin_ / "age").write_text(f'#!/bin/sh\necho "age $@" >> {self.log}\ncp "$6" "$5"\n')
        for f in bin_.iterdir(): f.chmod(0o755)
        self.work_root = self.tmp / "tmp"; self.work_root.mkdir()
        self.env = {**os.environ, "PATH": f"{bin_}:{os.environ['PATH']}", "TMPDIR": str(self.work_root)}
        self.env.pop("POSHTIBAN_BACKUP_AGE_KEY", None)
        self.dump = self.tmp / "db-1.dump"; self.dump.write_text("DUMP")
        self.docs = self.tmp / "docs-1.tar.gz"
        (self.tmp / "a.jpg").write_text("x")
        with tarfile.open(self.docs, "w:gz") as t: t.add(self.tmp / "a.jpg", arcname="private/a.jpg")

    def run_script(self, *args, **extra):
        return subprocess.run(["bash", str(SCRIPT), *map(str, args)], env={**self.env, **extra}, capture_output=True, text=True)

    def workdir(self, r):
        m = re.search(r"into (\S+)/documents/", r.stdout); self.assertTrue(m, r.stdout); return Path(m.group(1))

    def test_needs_two_arguments(self):
        r = self.run_script(self.dump)
        self.assertEqual(r.returncode, 2); self.assertIn("usage", r.stderr)
        self.assertEqual(list(self.work_root.iterdir()), [])

    def test_restores_into_private_fresh_folder(self):
        r = self.run_script(self.dump, self.docs, "newdb")
        self.assertEqual(r.returncode, 0, r.stderr)
        w = self.workdir(r)
        self.assertEqual(stat.S_IMODE(w.stat().st_mode), 0o700)
        self.assertEqual(stat.S_IMODE((w / "documents").stat().st_mode), 0o700)
        self.assertTrue((w / "documents" / "private" / "a.jpg").exists())
        self.assertNotEqual(w, Path("/tmp/poshtiban-restore"))
        self.assertIn("createdb --owner=poshtiban_owner newdb", self.log.read_text())
        self.assertIn("--dbname=newdb <DUMP", self.log.read_text())
        self.assertRegex(self.log.read_text(), r"psql .*--dbname=newdb <-- Two database users")   # the API's limited rights
        self.assertNotEqual(self.workdir(self.run_script(self.dump, self.docs)), w, "a new folder each run")

    def test_age_files_are_decrypted_first(self):
        d = self.tmp / "db-1.dump.age"; d.write_text("DUMP"); t = self.tmp / "docs-1.tar.gz.age"; t.write_bytes(self.docs.read_bytes())
        r = self.run_script(d, t, POSHTIBAN_BACKUP_AGE_KEY="/keys/backup.key")
        self.assertEqual(r.returncode, 0, r.stderr)
        w = self.workdir(r)
        log = self.log.read_text()
        self.assertEqual(log.count("age -d -i /keys/backup.key"), 2)
        self.assertIn("<DUMP", log)
        self.assertTrue((w / "documents" / "private" / "a.jpg").exists())
        self.assertEqual(sorted(p.name for p in w.iterdir()), ["documents"], "no decrypted copy is left behind")

    def test_failed_restore_removes_decrypted_copies(self):
        d = self.tmp / "db-1.dump.age"; d.write_text("DUMP"); t = self.tmp / "docs-1.tar.gz.age"; t.write_bytes(self.docs.read_bytes())
        (self.tmp / "bin" / "pg_restore").write_text("#!/bin/sh\nexit 1\n")
        r = self.run_script(d, t, POSHTIBAN_BACKUP_AGE_KEY="/keys/backup.key")
        self.assertNotEqual(r.returncode, 0)
        left = [p.name for w in self.work_root.iterdir() for p in w.rglob("*") if p.is_file()]
        self.assertEqual([n for n in left if n.endswith((".dump", ".tar.gz"))], [], "no plaintext left behind")

    def test_age_file_without_key_fails_before_touching_the_database(self):
        d = self.tmp / "db-1.dump.age"; d.write_text("DUMP")
        r = self.run_script(d, self.docs)
        self.assertNotEqual(r.returncode, 0); self.assertIn("POSHTIBAN_BACKUP_AGE_KEY", r.stderr)
        self.assertFalse(self.log.exists())


if __name__ == "__main__":
    unittest.main()
