## Codebase Gotchas & Hard Rules
- **No Frameworks / No Build Step:** Backend is procedural/modular PHP 8.5 (no OOP frameworks). Frontend is pure vanilla HTML/CSS/JS—do not introduce npm packages or build tooling.
- **Database:** Local PostgreSQL 18 database is `defaultdb`; DB config lives in `config/db.php` (secrets in `.env`). Always use prepared statements.
- **API Contract:** Every endpoint must return `{"success": true, "data": ...}` or `{"success": false, "error": "message"}`.
- **Repo-Specific Gotchas:** *(Add real traps here—e.g., where shared helpers live, non-obvious table constraints, or Gemini response-parsing quirks.)*

## Workflow
- State assumptions and exact `file:line` targets and wait for approval before editing files or DB records. Touch only what the task requires.
- Never commit to `main`; use a task branch.

## Skills (Load Only When Relevant)
- ** Do not create pull requests, commits, or push when I haven't said so
- **After edits / before committing:** Follow `.claude/skills/verify/SKILL.md` for syntax checks, endpoint verification, and git diff inspection.
