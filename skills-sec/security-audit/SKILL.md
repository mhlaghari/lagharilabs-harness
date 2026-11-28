---
name: security-audit
description: Review trust boundaries and distinguish confirmed source findings from missing deployment evidence.
---

# Source security audit

Map entry points, principals, assets and their enforcement points. Record the reviewed revision and coverage. Trace candidates in the source and cite the line that makes the security decision. Keep missing deployment facts in a separate list.

For every candidate, name the lower-trust principal, accepted input or action, intended control, crossed boundary, affected principal or resource, and concrete observed or owner-observable result. Do not elevate a missing best practice, guessed deployment behavior, generic parser crash, or self-impact into a security finding.

Deployment controls, proxy behavior, provider settings, browser headers, identity policy, broker ACLs, packaging, and topology are real controls. If they are required and absent from the repository, do not assume either presence or absence. Use `needs_validation` with the exact missing fact and a safe owner-observed or local plan.

For each confirmed finding, identify the invariant the code must enforce and the narrowest source change that enforces it at the last trusted decision point. Prefer specific repository-relative changes and regression tests over generic hardening advice. The audit describes fixes; it does not modify target source.

Use persona finding blocks in chat. The included upstream validators and report-schema.json are for owners checking separate, upstream-format reports and coverage ledgers.

Adapted from https://github.com/cloudflare/security-audit-skill (MIT).
