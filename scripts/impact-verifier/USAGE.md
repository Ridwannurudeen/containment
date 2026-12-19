# Impact record verifier

Check an As-Found impact assessment record yourself, offline. You only need
Node.js 18 or later. The verifier uses no packages and makes no network
requests. It reads the downloaded HTML file as text and never opens, renders
or runs it.

## What a record contains

The Impact assessment record's **Download** button saves one HTML file named
`impact-record-<failed item>-<hash>.html`. Near the top it states the
**Record evidence hash (SHA-256)**. At the very end it holds the record's
data as canonical JSON (sorted keys, no added whitespace). The record evidence
hash is the SHA-256 of the UTF-8 bytes of that JSON text.

The verifier reads that JSON, computes its SHA-256 with Node's own crypto,
and checks that:

1. the file has exactly one canonical JSON block, as the last element, in the
   exact form the app writes, and contains no script;
2. the JSON parses and is in the app's canonical form;
3. its SHA-256 equals the record evidence hash written in the file (and the
   hash in the file name, when the file still has its original name);
4. the record format is `asfound-impact-record/2` and every required field is
   present and well formed.

## Commands (PowerShell)

Run these from the repository folder. Replace the file names with yours.

Check one record:

```powershell
node .\scripts\impact-verifier\verify.mjs "$HOME\Downloads\impact-record-REF-100G-<hash>.html"
$LASTEXITCODE
```

Compare two records, for example the original export and the corrected one
(the first file is A, the second is B):

```powershell
node .\scripts\impact-verifier\verify.mjs "$HOME\Downloads\original.html" "$HOME\Downloads\corrected.html"
```

Exit code `0` means every check passed; `1` means at least one check failed;
`2` means the command was used wrongly.

Each check prints one line starting with `PASS`, `FAIL` or `INFO`, then
`Result: PASS` or `Result: FAIL` for the file.

### What the comparison shows

When both records pass, the verifier reads their canonical JSON and reports:

- totals for each outcome and the number of results needing review, and
  whether the totals are unchanged;
- each result whose outcome or review status changed;
- each lot whose decision changed (outcome, results needing review, customer
  review or not shipped);
- customers who left, entered or stayed in review;
- approvals that went stale: approved in A, but in B the approval covers older
  evidence, so the release gate does not accept it;
- notices withdrawn in B, with the look-back hash and revision they were
  written for and the ones that superseded them.

For the fictional mass-v3 sample, the original export against the corrected
one (the recorded values of GP-BAL01-03 and GP-BAL01-20 exchanged) shows every
total unchanged (49, 8, 8; 16 needing review) while Fictional Customer B leaves
review, the GP-26Q4 approval goes stale and the draft notice for Customer B on
GP-26Q2 is withdrawn.

If either record fails, the comparison is skipped.

### A second check without Node

The same hash can be computed with PowerShell alone (Windows PowerShell 5.1 or
PowerShell 7):

```powershell
$html = Get-Content -Raw -Encoding UTF8 "$HOME\Downloads\impact-record-REF-100G-<hash>.html"
$m = [regex]::Match($html, '<pre class="canonical">([^<]*)</pre></body></html>\s*$')
$json = $m.Groups[1].Value.Replace('&lt;', '<').Replace('&gt;', '>').Replace('&amp;', '&')
$bytes = [Text.Encoding]::UTF8.GetBytes($json)
-join ([Security.Cryptography.SHA256]::Create().ComputeHash($bytes) | ForEach-Object { $_.ToString('x2') })
```

The printed hash should equal the record evidence hash in the file.

## What PASS means

The file is internally consistent: the canonical JSON it carries hashes to the
record evidence hash it states, and it has the shape of an As-Found impact
record. Every finding the verifier prints, including the comparison, is read
from that JSON.

## What PASS does not mean

- It does not prove who produced the file or when. The hash is not a
  signature. Anyone who edits the JSON can also recompute and replace the
  written hash, and the file would still pass.
- To rely on a record, obtain its record evidence hash through a channel you
  trust (for example, read it in the app yourself) and check that it matches.
- The tables shown above the JSON are not checked. Read findings from the
  verifier's output, not from the rendered page, when the two could differ.
- The look-back evidence hash inside the record is reported, not recomputed;
  recomputing it needs the lab data, which the record does not carry.
- The copy attached to a Jira work item omits stored evidence and some saved
  details, so it has its own record evidence hash, different from the full
  download's.

## For developers: running the tests

The tests make real records with the app's compiled code (its Download and
Attach paths), then check that authentic files pass, that altered JSON, a
wrong stated hash, malformed or ambiguous documents fail, and that the
original and corrected exports compare as described above. They need the
forge build output, so build first:

```powershell
cd forge; npm test; cd ..
node --test .\scripts\impact-verifier\verify.test.mjs
```

Name the test file. On Node 24, `node --test scripts/impact-verifier/` treats
the folder as a module to run and fails before any test starts.
