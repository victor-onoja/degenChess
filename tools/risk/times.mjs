// When each move of a finished game was played, recovered from the chain. The contract keeps the moves but
// not their times, so this finds the block of the last move and walks back through MoveMade events.
import { parseAbiItem } from "viem";

const MOVE_MADE = parseAbiItem("event MoveMade(uint256 indexed gameId, address indexed player, uint16 move, uint8 captured, uint256 value)");
const SPAN = 100n; // the public RPC refuses wider log queries
const PARALLEL = 5;

/** The last block whose timestamp is at or before `ts`. */
export async function blockAt(getBlock, ts) {
  const head = await getBlock();
  if (Number(head.timestamp) <= ts) return head.number;
  let hi = head; // always after ts
  let step = 1000n;
  let lo;
  for (;;) {
    const n = hi.number > step ? hi.number - step : 0n;
    const b = await getBlock(n);
    if (Number(b.timestamp) <= ts || n === 0n) {
      lo = b;
      break;
    }
    hi = b;
    step *= 4n;
  }
  while (hi.number - lo.number > 1n) {
    const mid = await getBlock((hi.number + lo.number) / 2n);
    if (Number(mid.timestamp) <= ts) lo = mid;
    else hi = mid;
  }
  return lo.number;
}

/**
 * Unix seconds of every move, oldest first, or null if they can't all be found within `maxBlocks`
 * (a game with no clock can last days: not worth the scan).
 */
export async function moveTimes(t, game, maxBlocks = 30_000n) {
  const getBlock = (blockNumber) => t.public.getBlock(blockNumber === undefined ? {} : { blockNumber });
  let to = await blockAt(getBlock, game.lastMoveAt);
  const floor = to > maxBlocks ? to - maxBlocks : 0n;
  const logs = [];
  while (logs.length < game.moveCount && to > floor) {
    const ranges = [];
    for (let i = 0; i < PARALLEL && to > floor; i++) {
      const from = to - SPAN + 1n > floor ? to - SPAN + 1n : floor;
      ranges.push({ fromBlock: from, toBlock: to });
      to = from > 0n ? from - 1n : 0n;
    }
    const pages = await Promise.all(ranges.map((r) => t.public.getLogs({ address: t.chess, event: MOVE_MADE, args: { gameId: BigInt(game.id) }, ...r })));
    logs.push(...pages.flat());
  }
  if (logs.length !== game.moveCount) return null;
  logs.sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
  const stamps = new Map();
  for (const l of logs) if (l.blockTimestamp != null) stamps.set(l.blockNumber, Number(l.blockTimestamp));
  const missing = [...new Set(logs.map((l) => l.blockNumber))].filter((n) => !stamps.has(n));
  for (let i = 0; i < missing.length; i += 10) {
    const blocks = await Promise.all(missing.slice(i, i + 10).map((n) => getBlock(n)));
    for (const b of blocks) stamps.set(b.number, Number(b.timestamp));
  }
  return logs.map((l) => stamps.get(l.blockNumber));
}

/** Milliseconds spent on each move. The first has no earlier move to measure from, so it takes the median. */
export function thinkingTimes(stamps) {
  const gaps = stamps.slice(1).map((s, i) => Math.max(0, s - stamps[i]) * 1000);
  const sorted = [...gaps].sort((a, b) => a - b);
  return [sorted[sorted.length >> 1] ?? 0, ...gaps];
}
