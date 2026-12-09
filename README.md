# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/yuxiaoyaoo/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/yuxiaoyaoo/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar over DefiLlama's sealed snapshot. It ranks 200 protocols that record no token by the value a token would carry if the record stayed as it is, and gives each one a seven-step farm plan with what every step costs and how long it takes.

The model does not price TVL at a flat multiple. It measures what the market already pays for a dollar of TVL in each category, from the 128 protocols in the snapshot that do trade, and prices a pre-token protocol against its own peers:

```
implied value = TVL x peer multiple x pre-token discount x growth x maturity
```

The peer multiple is the median market cap over TVL of the live protocols in the same category, shrunk toward the whole-market median in log space when fewer than three peers trade, so a single outlier cannot carry a category. The page is static: `main.ts` writes `data.js` beside it, and `dashboard/` renders the board, a detail view per protocol, the live tokens set aside and the model's own notes with no network.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=864xtg8r&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
