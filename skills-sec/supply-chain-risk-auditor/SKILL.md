---
name: supply-chain-risk-auditor
description: Review pinned dependency versions using local advisory data and record gaps in coverage.
---

# Dependency review

Identify the ecosystem, lockfile and exact resolved version. Check vendored metadata, install scripts and integrity fields. Use the offline OSV or Trivy wrapper with owner-prepared databases. Record the database date and which dependencies the scanner recognized.

- **Unassessable is not risk.** PyPI publishes no maintainer ACL and Go has no registry;
  those rows say what could not be known, not what is wrong.
- **The coverage table bounds every claim.** "No advisories" means "none among what was
  assessed" — check the assessed count before repeating a clean verdict.
- **Quote figures verbatim.** Do not re-derive, round, or embellish the report's
  numbers; every one is reproducible from the artifact.
- **Absence from the findings is not endorsement.** A dependency with no findings was
  measured against these criteria only.

Adapted from https://github.com/trailofbits/skills (CC-BY-SA-4.0).
