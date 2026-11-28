---
name: fp-check
description: Check whether a reported security issue is reachable and whether another control already covers it.
---

# False positive check

Restate the claim and check where data crosses a trust boundary.

- **Execution context**: When and how is this code path reached during normal execution?
- **Caller analysis**: What functions call this code and what input constraints do they impose?
- **Architectural context**: Is this part of a larger security system with multiple protection layers?
- **Historical context**: Any recent changes, known issues, or previous security reviews of this code area?

Look for evidence that refutes the claim. Record the specific guard, caller or deployment assumption. Distinguish confirmed findings from cases that still lack evidence.

Adapted from https://github.com/trailofbits/skills (CC-BY-SA-4.0).
