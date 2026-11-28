---
name: variant-analysis
description: Find and triage other occurrences of a known defect in the owner’s source.
---

# Variant analysis

State the failed invariant at the original location. Identify similar API calls, types and validation paths.

**2. Create an exact match.** Write a pattern matching ONLY the known instance and confirm
it hits. A pattern that matches nothing means you have misunderstood the bug, and every
search built on it is calibrated against the wrong code.

**3–4. Generalize one element at a time.** Climb from the exact match toward the pattern
family, running and reading all matches after each single change. Stop when more than half
the matches are noise.

Read each remaining call site and its protections independently. Name the source locations sharing the defect, the rejected matches, and the regression check for the fix.

Adapted from https://github.com/trailofbits/skills (CC-BY-SA-4.0).
