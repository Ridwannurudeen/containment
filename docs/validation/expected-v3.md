# Frozen mass-v3 reference answers

The first three runs were computed from the transcribed inputs and published rules and frozen in
`cc89553` before the application comparison. The saved-onset amendment was added in `231fe30`.
All four runs use Step. The July 14 run assumes a hypothetical onset, and the corrected run starts
again from the unpinned policy with two values exchanged. The last run saves the July 14 onset (the
date of a linked ticket, approved by a second person) and then exchanges the values of two weighings
taken after it. See the [recheck guide](README.md) for the arithmetic and the
[failure, observations and adjustments](reference/sample.mjs) for the inputs.

| Figure | Saved Step | July 14 preview | Corrected export | July 14 saved, amended export |
| --- | ---: | ---: | ---: | ---: |
| Recorded measurements | 71 | 71 | 71 | 71 |
| In scope | 65 | 65 | 65 | 65 |
| conform | 49 | 54 | 49 | 54 |
| fail | 8 | 4 | 8 | 4 |
| indeterminate | 8 | 7 | 8 | 7 |
| out of scope | 6 | 6 | 6 | 6 |
| Require review | 16 | 11 | 16 | 11 |
| GP-26Q1 | 0 | 0 | 0 | 0 |
| GP-26Q2 | 1 | 0 | 0 | 0 |
| GP-26Q3 | 8 | 5 | 8 | 4 |
| GP-26Q4 | 7 | 6 | 8 | 7 |
| Shipped customers requiring review | Fictional Customer B, Fictional Customer C | Fictional Customer C | Fictional Customer C | Fictional Customer C |
| Unshipped lots requiring review | GP-26Q4 | GP-26Q4 | GP-26Q4 | GP-26Q4 |

The six out-of-scope readings were taken after the REF-B adjustment and before the June
REF-100G adjustment. They have no verdict within this look-back.

With the July 14 onset saved, the first exchange (GP-BAL01-03 and GP-BAL01-20) preserves every verdict.
Every in-scope BAL-01 reading conforms because the June adjustment came before the label.
The saved-onset run exchanges GP-BAL03-03 and GP-BAL03-06, two BAL-03 weighings after the label
in different lots. This keeps the totals and moves one flagged result from lot GP-26Q3 into
the held lot GP-26Q4.

| Figure | July 14 saved, first exchange | July 14 saved, amended export |
| --- | ---: | ---: |
| conform | 54 | 54 |
| fail | 4 | 4 |
| indeterminate | 7 | 7 |
| out of scope | 6 | 6 |
| Require review | 11 | 11 |
| GP-26Q1 | 0 | 0 |
| GP-26Q2 | 0 | 0 |
| GP-26Q3 | 5 | 4 |
| GP-26Q4 | 6 | 7 |
| Flagged IDs that differ from the July 14 saved onset | 0 | 2 |

| Measurement | In scope | Saved Step | July 14 preview | Corrected export | Corrected export value (mg) | July 14 saved, amended export | Amended value (mg) |
| --- | --- | --- | --- | --- | ---: | --- | ---: |
| GP-BAL01-PRE-01 | no | out of scope | out of scope | out of scope | 99988 | out of scope | 99988 |
| GP-BAL01-PRE-02 | no | out of scope | out of scope | out of scope | 100007 | out of scope | 100007 |
| GP-BAL01-PRE-03 | no | out of scope | out of scope | out of scope | 100018 | out of scope | 100018 |
| GP-BAL01-PRE-04 | no | out of scope | out of scope | out of scope | 99975 | out of scope | 99975 |
| GP-BAL01-PRE-05 | no | out of scope | out of scope | out of scope | 100003 | out of scope | 100003 |
| GP-BAL01-PRE-06 | no | out of scope | out of scope | out of scope | 99994 | out of scope | 99994 |
| GP-BAL02-01 | yes | conform | conform | conform | 100014 | conform | 100014 |
| GP-BAL02-02 | yes | conform | conform | conform | 99978 | conform | 99978 |
| GP-BAL02-03 | yes | conform | conform | conform | 100035 | conform | 100035 |
| GP-BAL02-04 | yes | conform | conform | conform | 99992 | conform | 99992 |
| GP-BAL02-05 | yes | conform | conform | conform | 100041 | conform | 100041 |
| GP-BAL02-06 | yes | conform | conform | conform | 99970 | conform | 99970 |
| GP-BAL02-07 | yes | conform | conform | conform | 100005 | conform | 100005 |
| GP-BAL02-08 | yes | conform | conform | conform | 100026 | conform | 100026 |
| GP-BAL02-09 | yes | conform | conform | conform | 99983 | conform | 99983 |
| GP-BAL02-10 | yes | conform | conform | conform | 100009 | conform | 100009 |
| GP-BAL02-11 | yes | conform | conform | conform | 99956 | conform | 99956 |
| GP-BAL02-12 | yes | conform | conform | conform | 100031 | conform | 100031 |
| GP-BAL02-13 | yes | conform | conform | conform | 99997 | conform | 99997 |
| GP-BAL02-14 | yes | conform | conform | conform | 100048 | conform | 100048 |
| GP-BAL02-15 | yes | conform | conform | conform | 99979 | conform | 99979 |
| GP-BAL02-16 | yes | conform | conform | conform | 100012 | conform | 100012 |
| GP-BAL02-17 | yes | conform | conform | conform | 100037 | conform | 100037 |
| GP-BAL02-18 | yes | conform | conform | conform | 99991 | conform | 99991 |
| GP-BAL02-19 | yes | conform | conform | conform | 100022 | conform | 100022 |
| GP-BAL01-01 | yes | conform | conform | conform | 99986 | conform | 99986 |
| GP-BAL01-02 | yes | conform | conform | conform | 100009 | conform | 100009 |
| GP-BAL01-03 | yes | fail | conform | conform | 100015 | conform | 100034 |
| GP-BAL01-04 | yes | conform | conform | conform | 99973 | conform | 99973 |
| GP-BAL01-05 | yes | conform | conform | conform | 100005 | conform | 100005 |
| GP-BAL01-06 | yes | conform | conform | conform | 100018 | conform | 100018 |
| GP-BAL01-07 | yes | conform | conform | conform | 99959 | conform | 99959 |
| GP-BAL01-08 | yes | fail | conform | fail | 100027 | conform | 100027 |
| GP-BAL01-09 | yes | conform | conform | conform | 100002 | conform | 100002 |
| GP-BAL01-10 | yes | conform | conform | conform | 99991 | conform | 99991 |
| GP-BAL01-11 | yes | fail | conform | fail | 100046 | conform | 100046 |
| GP-BAL01-12 | yes | conform | conform | conform | 100013 | conform | 100013 |
| GP-BAL01-13 | yes | conform | conform | conform | 99967 | conform | 99967 |
| GP-BAL01-14 | yes | indeterminate | conform | indeterminate | 100020 | conform | 100020 |
| GP-BAL01-15 | yes | conform | conform | conform | 100007 | conform | 100007 |
| GP-BAL01-16 | yes | conform | conform | conform | 99982 | conform | 99982 |
| GP-BAL01-17 | yes | conform | conform | conform | 100011 | conform | 100011 |
| GP-BAL01-18 | yes | fail | conform | fail | 100029 | conform | 100029 |
| GP-BAL01-19 | yes | conform | conform | conform | 99994 | conform | 99994 |
| GP-BAL01-20 | yes | conform | conform | fail | 100034 | conform | 100015 |
| GP-BAL01-21 | yes | conform | conform | conform | 99978 | conform | 99978 |
| GP-BAL01-22 | yes | conform | conform | conform | 100003 | conform | 100003 |
| GP-BAL01-23 | yes | conform | conform | conform | 100016 | conform | 100016 |
| GP-BAL03-01 | yes | conform | conform | conform | 100012 | conform | 100012 |
| GP-BAL03-02 | yes | conform | conform | conform | 99981 | conform | 99981 |
| GP-BAL03-03 | yes | fail | fail | fail | 100055 | conform | 99964 |
| GP-BAL03-04 | yes | conform | conform | conform | 100004 | conform | 100004 |
| GP-BAL03-05 | yes | fail | fail | fail | 100028 | fail | 100028 |
| GP-BAL03-06 | yes | conform | conform | conform | 99964 | fail | 100055 |
| GP-BAL03-07 | yes | conform | conform | conform | 100009 | conform | 100009 |
| GP-BAL03-08 | yes | fail | fail | fail | 100062 | fail | 100062 |
| GP-BAL03-09 | yes | conform | conform | conform | 99989 | conform | 99989 |
| GP-BAL03-10 | yes | conform | conform | conform | 100017 | conform | 100017 |
| GP-BAL03-11 | yes | conform | conform | conform | 99996 | conform | 99996 |
| GP-BAL03-12 | yes | indeterminate | indeterminate | indeterminate | 100020 | indeterminate | 100020 |
| GP-DOSE01-01 | yes | indeterminate | indeterminate | indeterminate | 50006 | indeterminate | 50006 |
| GP-DOSE01-02 | yes | conform | conform | conform | 49988 | conform | 49988 |
| GP-DOSE01-03 | yes | fail | fail | fail | 50031 | fail | 50031 |
| GP-DOSE01-04 | yes | indeterminate | indeterminate | indeterminate | 50003 | indeterminate | 50003 |
| GP-DOSE01-05 | yes | conform | conform | conform | 49980 | conform | 49980 |
| GP-DOSE01-06 | yes | indeterminate | indeterminate | indeterminate | 50014 | indeterminate | 50014 |
| GP-DOSE01-07 | yes | indeterminate | indeterminate | indeterminate | 50022 | indeterminate | 50022 |
| GP-DOSE01-08 | yes | conform | conform | conform | 49993 | conform | 49993 |
| GP-DOSE01-09 | yes | indeterminate | indeterminate | indeterminate | 50009 | indeterminate | 50009 |
| GP-DOSE01-10 | yes | conform | conform | conform | 49985 | conform | 49985 |
| GP-DOSE01-11 | yes | indeterminate | indeterminate | indeterminate | 50001 | indeterminate | 50001 |
