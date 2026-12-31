# agent-read

Public MIT repository (`gainflow-ai/agent-read`): an Agent Skill (`skills/agent-read/SKILL.md`) and lightweight zero-Playwright Node 20+ CLI (`src/`) for token-lean web reading, `localhost` inspection, and HTTP-vs-browser auditing.

## Commands

```bash
npm run typecheck   # TypeScript strict check
npm test            # Compile, run unit + localhost CDP integration tests, rebuild dist/
npm run build       # Emit dist/ and mark dist/cli.js executable
node dist/cli.js --help
```

## Boundaries

- Keep runtime dependencies minimal and pure JS/TS (no Playwright or Chromium download).
- Keep the SPA/JS escalation detector in `src/js-detector.ts` to simple, transparent, public heuristics. Never import or copy proprietary routing rules or worker code from private Gainflow repositories.
- Never claim in docs, README, or `SKILL.md` that this tool or Gainflow bypasses anti-bot protections, CAPTCHAs, WAFs, or login walls.
- Every number and sample output in `README.md`, `SKILL.md` and `bench/README.md` comes from a real run. Rerun `bench/` (`npm install && npm run bench` inside it) before changing one.
