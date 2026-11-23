import test from "node:test";
import assert from "node:assert/strict";

import {
  COST_ASSUMPTIONS,
  DEV_USAGE,
  SOURCE_STATS,
  estimateImplementationCost,
} from "../cost.js";

test("实现成本：按开发过程 tokens 折算费用", () => {
  const usage = { input: 100000, output: 10000, cacheRead: 900000 };
  const cost = estimateImplementationCost(usage, { chars: 36000 }, undefined, COST_ASSUMPTIONS);

  assert.equal(cost.codeTokens, 10000);
  assert.equal(cost.missTokens, 100000);
  assert.equal(cost.hitTokens, 900000);
  assert.equal(cost.outputTokens, 10000);

  // 空闲价：输入未命中 ¥1/M、命中 ¥0.02/M、输出 ¥4/M。
  assert.ok(Math.abs(cost.off.miss - 0.1) < 1e-12);
  assert.ok(Math.abs(cost.off.hit - 0.018) < 1e-12);
  assert.ok(Math.abs(cost.off.out - 0.04) < 1e-12);
  assert.ok(Math.abs(cost.off.total - 0.158) < 1e-12);

  // 高峰价是空闲价的两倍。
  assert.ok(Math.abs(cost.peak.total - cost.off.total * 2) < 1e-12);
});

test("实现成本：默认会把 OpenCode 与其他工具一起计入", () => {
  const cost = estimateImplementationCost();
  assert.ok(SOURCE_STATS.lines > 0);
  assert.ok(SOURCE_STATS.chars > 0);
  assert.equal(DEV_USAGE.opencode.sessions, 2);
  assert.equal(cost.missTokens, DEV_USAGE.total.input);
  assert.equal(cost.hitTokens, DEV_USAGE.total.cacheRead);
  assert.equal(cost.outputTokens, DEV_USAGE.total.output);
  assert.ok(cost.off.total > 1);
  assert.ok(cost.peak.total > cost.off.total);
});
