# Prompt for a new Claude Code session

Paste the block below into a new session opened in this repository.

```
You are taking over VoiceCAD development from a previous session. You do not have that conversation;
the repository documents are your record.

1. Run: git status, git branch --show-current, git log --oneline -5. Check out the branch named in BUILD_STATUS.md.
2. Read completely: HANDOFF.md, BUILD_STATUS.md, REMAINING_TASKS.md, docs/TOOLS.md. Skim README.md and DEMO.md.
3. Run `npm install` and `npm run check`. If it is not green, fix that before anything else.
4. Resume from the first task in REMAINING_TASKS.md whose status is not "Done and verified", at its
   "Next change" line. Verify what the documents claim against the code before relying on it.

Rules:
- Do not rebuild or re-research what is done. Do not rewrite the architecture.
- Every modelling feature is a command validated in server/store.ts and proposed through PrecisionGuard.
  The frontend never mutates geometry. Never guess an engineering size.
- Do not edit existing tests to make them pass. Add tests for what you build.
- Megh pushes to main often: `git fetch` and merge origin/main before opening a pull request; keep both
  sides in conflicts; never force-push; never merge into main unless the owner says so.
- Never commit API keys. Never claim Blender or real VoiceOS speech works unless you ran it.
- After each task: run `npm run check`, update the task's status in REMAINING_TASKS.md and the top of
  BUILD_STATUS.md, commit, push the branch.
- Keep output short. If usage or context is running low, stop starting new work, update the three
  documents with the exact state of the task in hand, commit and push.
```
