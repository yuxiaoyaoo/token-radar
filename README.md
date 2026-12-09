# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/yuxiaoyaoo/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/yuxiaoyaoo/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar over DefiLlama's sealed snapshot. It ranks 200 protocols that record no token by the value a token would carry if the record stayed as it is, and gives each one a seven-step farm plan with what every step costs and how long it takes.

The model does not price TVL at a flat multiple. Across the 128 protocols in the snapshot that already trade, the median market cap over TVL falls from about 0.65 for the smallest to about 0.03 for the largest, so value follows a size curve and not a constant. The model fits that curve from those 128 protocols by Huber IRLS, so one protocol trading at 400x its TVL cannot drag the line:

```
implied value = 10^(7.0506 + 0.4691 x log10 TVL) x pre-token discount
```

A slope under 1 is the whole point: value grows more slowly than TVL, so a protocol ten times larger is not worth ten times more.

The fit was checked, and the page shows the check. Five-fold cross-validation scores it at R² 0.150 against -0.003 for the flat multiple the starter shipped; adding seven-day growth and age makes it worse (0.118), so those terms were dropped from the value.

A separate logistic fit scores how much like a live protocol each row looks, and is shown beside the value rather than multiplied into it. It reads eight numeric signals (TVL, growth, age, chain count, name length, a version marker, and the protocol's TVL rank inside its category) plus 24 category dummies. That lifts AUC from 0.629 to 0.795, against 0.632 on a shuffled label and 0.116 Brier against 0.141 for always guessing the base rate. Two different held-out splits are reported — 0.686 on the last 30% of the snapshot and 0.814 on newer listings — so the number cannot rest on one lucky cut. Every row also carries a bootstrap range: resampling the live protocols 400 times swings the slope from about 0.25 to 0.69, so a single figure would overstate what the snapshot knows.

The page is static: `main.ts` writes `data.js` beside it, and `dashboard/` renders the board, a detail view per protocol, the live tokens set aside and the model's own notes with no network.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=864xtg8r&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
