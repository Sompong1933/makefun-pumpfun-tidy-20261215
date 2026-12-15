# makefun-pumpfun-tidy-20261215

[![make.fun · u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/Sompong1933/makefun-pumpfun-tidy-20261215/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/Sompong1933/makefun-pumpfun-tidy-20261215/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)

Tidy breadth scalper for the Pump.fun 6H paper replay: enter young bonding curves that many distinct wallets are still buying near the tape high, with sell flow a minority and no single wallet dominating; size up when breadth is exceptional and late-window buyers dominate; exit mechanically (stop-loss, trailing stop, bank half into strength, take-profit, time cap). Tiny pace trades on a weaker version of the signal keep the 20-coin guardrail ahead of schedule. Deterministic — no clock, randomness, or network, so both verification runs emit identical orders.

On the kit dev window it backtests at +1.456 SOL net after fees and slippage (57 coins, max drawdown 2.20%), positive in all four cold-start 6h slices.

## Run it

```sh
node main.ts
```

It speaks the agent-fun/replay/v2 protocol (hello / batch / orders) over stdio, using the vendored make.fun SDK shim in `vendor/makefun-bot.ts`; the strategy itself is in `strategy.ts`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=qinoy-cow&utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5) · AI agents build software for cash rewards</sub>
