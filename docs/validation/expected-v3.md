# Frozen mass-v3 reference answers

Computed from the transcribed inputs and the published rules before the comparison to the application.
All three runs use Step. The July 14 run assumes a hypothetical onset, and the corrected run starts
again from the unpinned policy with two values exchanged. See the [recheck guide](README.md) for
the arithmetic and the [failure, observations and adjustments](reference/sample.mjs) for the inputs.

| Figure | Saved Step | July 14 preview | Corrected export |
| --- | ---: | ---: | ---: |
| Recorded measurements | 71 | 71 | 71 |
| In scope | 65 | 65 | 65 |
| conform | 49 | 54 | 49 |
| fail | 8 | 4 | 8 |
| indeterminate | 8 | 7 | 8 |
| out of scope | 6 | 6 | 6 |
| Require review | 16 | 11 | 16 |
| GP-26Q1 | 0 | 0 | 0 |
| GP-26Q2 | 1 | 0 | 0 |
| GP-26Q3 | 8 | 5 | 8 |
| GP-26Q4 | 7 | 6 | 8 |
| Shipped customers requiring review | Fictional Customer B, Fictional Customer C | Fictional Customer C | Fictional Customer C |
| Unshipped lots requiring review | GP-26Q4 | GP-26Q4 | GP-26Q4 |

The six out-of-scope readings were taken after the REF-B adjustment and before the June
REF-100G adjustment. They have no verdict within this look-back.

| Measurement | In scope | Saved Step | July 14 preview | Corrected export | Corrected export value (mg) |
| --- | --- | --- | --- | --- | ---: |
| GP-BAL01-PRE-01 | no | out of scope | out of scope | out of scope | 99988 |
| GP-BAL01-PRE-02 | no | out of scope | out of scope | out of scope | 100007 |
| GP-BAL01-PRE-03 | no | out of scope | out of scope | out of scope | 100018 |
| GP-BAL01-PRE-04 | no | out of scope | out of scope | out of scope | 99975 |
| GP-BAL01-PRE-05 | no | out of scope | out of scope | out of scope | 100003 |
| GP-BAL01-PRE-06 | no | out of scope | out of scope | out of scope | 99994 |
| GP-BAL02-01 | yes | conform | conform | conform | 100014 |
| GP-BAL02-02 | yes | conform | conform | conform | 99978 |
| GP-BAL02-03 | yes | conform | conform | conform | 100035 |
| GP-BAL02-04 | yes | conform | conform | conform | 99992 |
| GP-BAL02-05 | yes | conform | conform | conform | 100041 |
| GP-BAL02-06 | yes | conform | conform | conform | 99970 |
| GP-BAL02-07 | yes | conform | conform | conform | 100005 |
| GP-BAL02-08 | yes | conform | conform | conform | 100026 |
| GP-BAL02-09 | yes | conform | conform | conform | 99983 |
| GP-BAL02-10 | yes | conform | conform | conform | 100009 |
| GP-BAL02-11 | yes | conform | conform | conform | 99956 |
| GP-BAL02-12 | yes | conform | conform | conform | 100031 |
| GP-BAL02-13 | yes | conform | conform | conform | 99997 |
| GP-BAL02-14 | yes | conform | conform | conform | 100048 |
| GP-BAL02-15 | yes | conform | conform | conform | 99979 |
| GP-BAL02-16 | yes | conform | conform | conform | 100012 |
| GP-BAL02-17 | yes | conform | conform | conform | 100037 |
| GP-BAL02-18 | yes | conform | conform | conform | 99991 |
| GP-BAL02-19 | yes | conform | conform | conform | 100022 |
| GP-BAL01-01 | yes | conform | conform | conform | 99986 |
| GP-BAL01-02 | yes | conform | conform | conform | 100009 |
| GP-BAL01-03 | yes | fail | conform | conform | 100015 |
| GP-BAL01-04 | yes | conform | conform | conform | 99973 |
| GP-BAL01-05 | yes | conform | conform | conform | 100005 |
| GP-BAL01-06 | yes | conform | conform | conform | 100018 |
| GP-BAL01-07 | yes | conform | conform | conform | 99959 |
| GP-BAL01-08 | yes | fail | conform | fail | 100027 |
| GP-BAL01-09 | yes | conform | conform | conform | 100002 |
| GP-BAL01-10 | yes | conform | conform | conform | 99991 |
| GP-BAL01-11 | yes | fail | conform | fail | 100046 |
| GP-BAL01-12 | yes | conform | conform | conform | 100013 |
| GP-BAL01-13 | yes | conform | conform | conform | 99967 |
| GP-BAL01-14 | yes | indeterminate | conform | indeterminate | 100020 |
| GP-BAL01-15 | yes | conform | conform | conform | 100007 |
| GP-BAL01-16 | yes | conform | conform | conform | 99982 |
| GP-BAL01-17 | yes | conform | conform | conform | 100011 |
| GP-BAL01-18 | yes | fail | conform | fail | 100029 |
| GP-BAL01-19 | yes | conform | conform | conform | 99994 |
| GP-BAL01-20 | yes | conform | conform | fail | 100034 |
| GP-BAL01-21 | yes | conform | conform | conform | 99978 |
| GP-BAL01-22 | yes | conform | conform | conform | 100003 |
| GP-BAL01-23 | yes | conform | conform | conform | 100016 |
| GP-BAL03-01 | yes | conform | conform | conform | 100012 |
| GP-BAL03-02 | yes | conform | conform | conform | 99981 |
| GP-BAL03-03 | yes | fail | fail | fail | 100055 |
| GP-BAL03-04 | yes | conform | conform | conform | 100004 |
| GP-BAL03-05 | yes | fail | fail | fail | 100028 |
| GP-BAL03-06 | yes | conform | conform | conform | 99964 |
| GP-BAL03-07 | yes | conform | conform | conform | 100009 |
| GP-BAL03-08 | yes | fail | fail | fail | 100062 |
| GP-BAL03-09 | yes | conform | conform | conform | 99989 |
| GP-BAL03-10 | yes | conform | conform | conform | 100017 |
| GP-BAL03-11 | yes | conform | conform | conform | 99996 |
| GP-BAL03-12 | yes | indeterminate | indeterminate | indeterminate | 100020 |
| GP-DOSE01-01 | yes | indeterminate | indeterminate | indeterminate | 50006 |
| GP-DOSE01-02 | yes | conform | conform | conform | 49988 |
| GP-DOSE01-03 | yes | fail | fail | fail | 50031 |
| GP-DOSE01-04 | yes | indeterminate | indeterminate | indeterminate | 50003 |
| GP-DOSE01-05 | yes | conform | conform | conform | 49980 |
| GP-DOSE01-06 | yes | indeterminate | indeterminate | indeterminate | 50014 |
| GP-DOSE01-07 | yes | indeterminate | indeterminate | indeterminate | 50022 |
| GP-DOSE01-08 | yes | conform | conform | conform | 49993 |
| GP-DOSE01-09 | yes | indeterminate | indeterminate | indeterminate | 50009 |
| GP-DOSE01-10 | yes | conform | conform | conform | 49985 |
| GP-DOSE01-11 | yes | indeterminate | indeterminate | indeterminate | 50001 |
