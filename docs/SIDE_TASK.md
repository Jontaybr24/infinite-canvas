# Side task: backup script (Claude; Gemini Neon may take over)

- Files: `scripts/backup.js`, `test/backup.test.js`. Touch nothing else.
- Goal: `node scripts/backup.js [dataDir] [outDir]` makes a consistent copy of every SQLite database in the data folder, safe while the server runs.
- Done when: `node --test test/backup.test.js` passes and both files are committed on `dev`.
- To resume: run that test, fix what fails, commit only these files.
