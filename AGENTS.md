# Agent rules
1. Read `BLUEPRINT.md` in full first. It is the contract; if something in it cannot work, write why in `docs/STATUS.md` and pick the closest option.
2. Work on branch `dev` only. Pushing `dev` is fine; never push to `main`. Never touch files outside this folder, never rewrite history.
3. Commit after every milestone (section 10), bumping `version` in package.json. Tests must pass first. Add a Co-Authored-By line naming the model that wrote it.
4. Edit existing files by diff, not full rewrites. No npm dependencies. Never commit `.env` or `data/`.
5. Do not weaken, skip or delete tests to get a pass. Do not change `public/shared/background.js` or its test.
6. Keep `docs/STATUS.md` current: milestones done, what is left, known problems. The next agent starts from it.
7. Do the work yourself. Do not call Claude, the claude CLI, or other agents.
