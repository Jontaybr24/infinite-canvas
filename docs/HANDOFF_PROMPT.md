Read AGENTS.md, BLUEPRINT.md and docs/STATUS.md in full, then build the project described in BLUEPRINT.md.
Start at the first unfinished milestone and work through them in order until milestone 7 is done.
After each milestone: run `npm test`, fix failures properly, update docs/STATUS.md, bump the version, commit on `dev`.
If a command is denied or you run short of time, finish the current milestone cleanly, record the state in docs/STATUS.md, and stop.
Use a temporary DATA_DIR and a random port for tests, and stop any server you start.
Do the task and return a digest. Do not call Claude, claude CLI, or other agents.
Digest: milestones done with commit hashes, last `npm test` totals, anything that differs from the blueprint, known problems. Max 25 lines.
