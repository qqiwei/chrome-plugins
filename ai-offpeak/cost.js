/**
 * 估算“把本扩展写出来”大约要花多少 DeepSeek V4.1 Flash token 费。
 * 纯计算，不联网、不读取文件。
 */

import { PRICES } from "./clock.js";

/** 统计范围：运行时代码 + 测试 + 构建脚本（不含文档、图标和打包产物）。 */
export const SOURCE_STATS = { files: 16, lines: 4417, chars: 136407 };

/**
 * 开发过程的 token 账本（快照：2026-11-22）。
 * OpenCode 数字来自本机 session 记录，含尝试 CLI 版本后又放弃的消耗；
 * 其他 AI 工具没有可读账单，按与 OpenCode 同一量级估算。
 */
const opencode = {
  sessions: 2,
  input: 645172,
  output: 222622,
  cacheRead: 131039360,
};

const otherTools = {
  input: opencode.input,
  output: opencode.output,
  cacheRead: opencode.cacheRead,
  estimated: true,
};

export const DEV_USAGE = {
  opencode,
  otherTools,
  total: {
    input: opencode.input + otherTools.input,
    output: opencode.output + otherTools.output,
    cacheRead: opencode.cacheRead + otherTools.cacheRead,
  },
};

export const COST_ASSUMPTIONS = {
  charsPerToken: 3.6,
};

const MILLION = 1e6;

export function estimateImplementationCost(
  usage = DEV_USAGE.total,
  stats = SOURCE_STATS,
  prices = PRICES.deepseek,
  assumptions = COST_ASSUMPTIONS
) {
  const chars = Math.max(0, Number(stats.chars) || 0);
  const codeTokens = chars / assumptions.charsPerToken;

  // session.tokens_input 是不含缓存命中的输入；cache_read 单独统计。
  const missTokens = Math.max(0, Number(usage.input) || 0);
  const hitTokens = Math.max(0, Number(usage.cacheRead) || 0);
  const outputTokens = Math.max(0, Number(usage.output) || 0);

  function priceAt(price) {
    const miss = (missTokens * price.miss) / MILLION;
    const hit = (hitTokens * price.hit) / MILLION;
    const out = (outputTokens * price.out) / MILLION;
    return { miss, hit, out, total: miss + hit + out };
  }

  return {
    stats,
    assumptions,
    usage,
    codeTokens,
    inputTokens: missTokens,
    outputTokens,
    hitTokens,
    missTokens,
    off: priceAt(prices.off),
    peak: priceAt(prices.peak),
  };
}
