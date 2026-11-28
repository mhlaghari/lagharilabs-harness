## Browser (agent-browser CLI)
For a real browser (JavaScript pages, clicks, forms, screenshots) run `agent-browser` with bash. The browser stays open between commands.
- `agent-browser open <url>`, then `agent-browser snapshot -i` lists interactive elements with refs such as @e12. On large pages pipe it through `grep` or `head`.
- Act on refs: `agent-browser click @e12`, `fill @e3 "text"`, `press Enter`. Refs stop working after the page changes: take a new snapshot first.
- Read without a snapshot: `get text <css>`, `get url`, `eval "<js expression>"`.
- Screenshot only when pixels matter: `agent-browser screenshot` prints the saved path; read that file.
- Finish with `agent-browser close`. Full guide, only if stuck: `agent-browser skills get core`.
