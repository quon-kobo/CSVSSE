# Code Signing Policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Signed Artifacts

- `CSVSSE.exe` — Windows portable executable built from tagged releases in this repository (`https://github.com/quon-kobo/CSVSSE`) via GitHub Actions (`.github/workflows/release.yml`).

## Team Roles

CSVSSE is maintained by a single maintainer (`QUON KOBO`):

- **Committers / Authors**: [@quon-kobo](https://github.com/quon-kobo)
- **Reviewers**: [@quon-kobo](https://github.com/quon-kobo)
- **Approvers**: [@quon-kobo](https://github.com/quon-kobo)

Release builds are produced on GitHub-hosted runners directly from public repository commits, and each release signing request is reviewed and approved by the maintainer.

## Privacy Policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

- Opening, editing, saving, and printing CSV files happen entirely locally on the user's machine.
- For optional update notifications, CSVSSE checks GitHub Releases (`latest.json`) once per day at startup. Only the version metadata request is made; no CSV contents, usage telemetry, or personal data are ever sent. This check can be disabled in Settings at any time.
