// Pump.fun 6H paper sprint entrypoint (agent-fun/replay/v2), tidy-panda edition.
// The grader runs `node main.ts`; the vendored SDK shim speaks
// hello/batch/orders over stdio and the strategy lives in strategy.ts.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
