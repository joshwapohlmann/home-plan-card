# Contributing

How work on home-plan is done: how a requirement becomes code, how a change is checked and how a release is made; what the card does is in the [README](README.md).

## Overview

```mermaid
flowchart LR
  req["docs/requirements.md"] --> dsn["docs/decisions.md"]
  dsn --> branch["branch: code and tests"]
  branch --> review["review: build, tests, trace, demo"]
  review -->|passes| main["merge into main"]
  review -->|fixes| branch
  main --> tag["tag v<version>"]
  tag --> release["GitHub Release with the built card"]
```

## Requirements and decisions

The documentation follows three traced levels in OpenFastTrace:

- A requirement (`feat~`) in `docs/requirements.md` states what the card must do and names no solution.
- A decision (`dsn~`) in `docs/decisions.md` states the chosen solution, the options it rejected and why, and lists the requirements it covers; a decision that covers a requirement only partly says so under `Gap:`.
- Code names the decision it implements in a comment tag `[impl->dsn~<name>~<revision>]` beside the implementing code.
- A decision changed after code implements it gets the next revision (`~2`); the trace reports the old tags as outdated until the code is updated.
- Lint: `oft trace -c BLACK_AND_WHITE -v failure_summaries -t _,now docs src demo README.md`; every `not ok` line is either a requirement without a decision (open work) or a defect.

## Changes

1. A change starts from a requirement and a decision on `main`; a change to either comes first.
2. Work happens on a branch from `main`, never on `main`.
3. Review: `npm ci && npm run build && npm test && npx tsc --noEmit`, the lint, the demo checks and screenshots (`demo/README.md`), and the diff against the decisions; then `git merge --no-ff`.

## Testing

- The demo home (`demo/`, [demo README](demo/README.md)) is a local Home Assistant with every device kind in every room and a simulation; `demo/start`, `demo/reset` and `demo/stop` run it.
- `demo/smoke.ts`, `demo/touch.ts`, `demo/phone.ts`, `demo/webkit.ts` and `demo/perf.ts` check that the card renders without errors, that taps reach their items, that gestures keep the plan under the fingers, and that frames stay within budget.
- A real home's plan used for testing stays in the instance data directory (`data/real-plan.yaml`, demo/README.md), outside the checkout, since it holds a home's layout and entity ids.

## Releases

- `package.json` holds the version; a tag `v<version>` on `main` starts `.github/workflows/release.yml`, which builds the card and attaches `home-plan-card.js` to the GitHub Release of that tag, from which Home Assistant's Marketplace installs it.
- `.github/workflows/validate.yml` runs the Marketplace validation (`hacs/action`) on every push and daily.

## Commits

- A commit message has a subject and a body: what was wrong or missing, what each part changes and how, what stayed out.
- Branches are merged, never rebased or force-pushed.
- Never commit secrets, instance data, `node_modules/` or `dist/`; the built card is never committed.
