# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/bupznguyen/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/bupznguyen/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar: it reads a sealed DefiLlama snapshot of the protocol universe, finds the protocols that record no token yet, and ranks them by an implied launch value with a farm plan for each.

The value model prices a launch off the snapshot's own figures, never off a list of names. Protocols whose token already trades are the yardstick: each category's multiple is the median market-cap/TVL of its traded peers, shrunk toward the market-wide median by sample size. A pre-token protocol is then priced as TVL × its category multiple, adjusted by a momentum factor from its 7-day TVL change and a maturity factor from how long it has been tracked with no token. The dashboard states the model, shows every row's full breakdown, and keeps the already-trading protocols in a separate table so the two are never mixed.

The dashboard is static and offline: a sortable, filterable board, a detail view per protocol with its valuation steps and farm plan, and the traded set kept apart.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <directory holding snapshot.json>
```

This writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` into `out/`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
