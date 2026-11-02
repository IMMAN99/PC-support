# Poshtiban PC - checks whether this PostgreSQL can index Persian text for search (pg_trgm).
# Does not change poshtiban_dev or poshtiban_test: it creates up to 4 temporary databases and deletes them.
# Usage: put the 4 files in one folder, open PowerShell there and run:
#   powershell -ExecutionPolicy Bypass -File .\check_trgm_windows.ps1
$ErrorActionPreference = "Continue"
$here = $PSScriptRoot
$psql = Get-ChildItem "C:\Program Files\PostgreSQL\*\bin\psql.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $psql) { Write-Host "psql.exe not found under C:\Program Files\PostgreSQL"; exit 1 }
$out = Join-Path $here "trgm-check-result.txt"
"== psql: $($psql.FullName)" | Out-File $out -Encoding utf8
& $psql.FullName --version 2>&1 | Out-File $out -Append -Encoding utf8
"== EDB installer registry" | Out-File $out -Append -Encoding utf8
Get-ItemProperty "HKLM:\SOFTWARE\PostgreSQL\Installations\*" -ErrorAction SilentlyContinue |
  Select-Object PSChildName, Version, Branding, "Base Directory", "Data Directory", Locale |
  Format-List | Out-File $out -Append -Encoding utf8
"== Windows: $((Get-CimInstance Win32_OperatingSystem).Caption) / culture $((Get-Culture).Name) / system locale $((Get-WinSystemLocale).Name)" | Out-File $out -Append -Encoding utf8
$user = Read-Host "PostgreSQL user that owns poshtiban_dev (press Enter for poshtiban)"
if (-not $user) { $user = "poshtiban" }
$sec = Read-Host "Password for $user (not shown, not saved)" -AsSecureString
$env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
$env:PGCLIENTENCODING = "UTF8"
function Run($db, $file) {
  & $psql.FullName -h 127.0.0.1 -U $user -d $db -X -q -f (Join-Path $here $file) 2>&1 | Out-File $out -Append -Encoding utf8
}
try {
  Run "poshtiban_dev" "trgm_setup.sql"
  "== results (fa_trigrams must be > 0 for Persian search to be indexed)" | Out-File $out -Append -Encoding utf8
  foreach ($db in "trgm_check_default", "trgm_check_c", "trgm_check_fa", "trgm_check_en") { Run $db "trgm_probe.sql" }
  Run "poshtiban_dev" "trgm_cleanup.sql"
} finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}
Write-Host "Done. Please send this file: $out"
