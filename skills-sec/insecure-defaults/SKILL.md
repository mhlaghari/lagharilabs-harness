---
name: insecure-defaults
description: Review default settings for authentication, secrets, cryptography and access control.
---

# Insecure defaults

Trace the application’s own configuration readers through startup and deployment. Review fallback secrets, default credentials, fail-open switches, weak cryptography, permissive access and debug output.

Candidates come in two shapes, judged differently:

- **Configurable**: a lookup with a fallback. Only a bug if the app runs with it. `env.get('K', 'x')` does; `env['K']` crashes instead, so it's fine.
- **Unconditional**: no configuration anywhere, insecure as written. About half of all findings. A missing env var is _not_ grounds to refute one.

Check production reachability, the effective value, downstream controls and any manifest override. Quote the affected file and line. Redact secret values.

Adapted from https://github.com/trailofbits/skills (CC-BY-SA-4.0).
