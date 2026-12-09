# CI

Create a baseline after reviewing the initial scan and add it to version control.

```sh
unused baseline create --out unused.baseline.json
unused check --baseline unused.baseline.json --fail-on candidate
```

The check reports new candidates and duplicate groups. Select `--fail-on duplicate`
to enforce duplicate policy, or omit the option for an informational check.
Exit code 1 means the selected policy failed. Exit code 2 means invalid input
or an incompatible baseline. Exit code 3 means analysis was incomplete.
An interruption returns 130.

Baselines identify candidates by path and duplicate groups by content digest and
sorted membership. Replacing the bytes at an existing candidate path keeps that
path baselined. A baseline leaves the scan classifications and `why` output intact.
