// node --test tools/risk/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { describe as describeGame, moveLog } from "./anticheat.mjs";
import { addToCareer, awayAt, careerVerdict, describeFocus, focusSummary } from "./fairplay.mjs";
import { decodeFocus, encodeFocus, focusMessage } from "../../src/lib/fairPlay.ts";

const f = (count, ms = 1000 * count) => ({ count, ms, hiddenMs: ms });

test("a focus record survives the store", () => {
  assert.deepEqual(decodeFocus(encodeFocus(f(2, 5300))), f(2, 5300));
  assert.equal(decodeFocus("1:x:0"), null);
  assert.equal(decodeFocus("-1:0:0"), null);
  assert.match(focusMessage(10143, "0xAbC", "7", 12, f(1)), /Game 10143:0xabc:7, move 12: left 1 times/);
});

test("a move before a side's first record is unknown; after it, no record means they stayed", () => {
  const entries = new Map([[5, f(0)], [9, f(2)], [8, f(1)]]); // White recorded from ply 5, Black from 8
  assert.equal(awayAt(entries, 3), null);
  assert.deepEqual(awayAt(entries, 5), f(0));
  assert.deepEqual(awayAt(entries, 7), { count: 0, ms: 0, hiddenMs: 0 });
  assert.deepEqual(awayAt(entries, 9), f(2));
  assert.equal(awayAt(entries, 6), null);
  assert.deepEqual(awayAt(entries, 10), { count: 0, ms: 0, hiddenMs: 0 });
  assert.equal(awayAt(new Map(), 1), null);
});

// The anti-cheat service's per-move view of White's moves 1, 3, ... 39: book for the first five, then every
// fourth move critical, and White found the engine's first choice on the critical ones.
const whiteMoves = Array.from({ length: 20 }, (_, i) => {
  const ply = 2 * i + 1;
  return { ply, book: i < 5, critical: i >= 5 && i % 4 === 1, top1: i % 4 === 1 };
});

test("the summary splits departures between critical moves and the rest", () => {
  const critical = whiteMoves.filter((m) => m.critical).map((m) => m.ply); // 11, 19, 27, 35
  const entries = new Map([[1, f(0)], [critical[0], f(1)], [critical[1], f(1)], [critical[2], f(2)], [13, f(1)]]);
  const s = focusSummary(entries, "white", whiteMoves);
  assert.equal(s.tracked, true);
  assert.equal(s.moves, 15); // book moves are left out
  assert.equal(s.away, 4);
  assert.equal(s.critical, 4);
  assert.equal(s.criticalAway, 3);
  assert.equal(s.criticalTopAway, 3);
  assert.deepEqual(s.awayPlies, [11, 13, 19, 27]);
  assert.match(describeFocus(s), /left the page on 4 of 15 moves .*on 3 of 4 critical moves, 3 of them then the engine's first choice/);
  assert.equal(focusSummary(entries, "black", []).tracked, false);
  assert.match(describeFocus(focusSummary(new Map(), "white", whiteMoves)), /no record from their device/);
});

test("an unanalysed game is still summed up from the moves", () => {
  const s = focusSummary(new Map([[2, f(0)], [6, f(1)]]), "black", [], 10);
  assert.deepEqual([s.moves, s.away, s.critical], [5, 1, 0]);
});

test("leaving on critical moves far more than on others is flagged; leaving often anyway is not", () => {
  const game = (critical, criticalAway, moves, away) => ({ tracked: true, moves, away, critical, criticalAway, criticalTopAway: criticalAway, awayMs: 0, awayPlies: [] });
  // Selective: 4 of 12 critical moves away, but only 1 of 88 others.
  let c;
  for (const s of [game(4, 2, 30, 2), game(4, 1, 30, 1), game(4, 1, 40, 1)]) c = addToCareer(c, s);
  assert.equal(c.games, 3);
  const v = careerVerdict(c);
  assert.ok(v && v.criticalRate > 0.3 && v.otherRate < 0.02);
  // Someone who checks their phone all game long: a third of every kind of move.
  let busy;
  for (let i = 0; i < 3; i++) busy = addToCareer(busy, game(4, 2, 30, 10));
  assert.equal(careerVerdict(busy), null);
  // Too few to say.
  assert.equal(careerVerdict(addToCareer(undefined, game(4, 2, 30, 2))), null);
  // A game the device didn't record changes nothing.
  assert.deepEqual(addToCareer(c, { tracked: false }), c);
});

test("the anti-cheat service is told about each watched move, and the log shows departures", () => {
  const uci = ["e2e4", "e7e5", "g1f3", "b8c6"];
  const d = describeGame({
    contract: "0x1234567890abcdef",
    game: { id: 3, white: "0xA", black: "0xB", result: 1, lastMoveAt: 1_700_000_000 },
    uci,
    stamps: [0, 2, 5, 9, 14],
    ratings: { white: { before: { rating: 1500, deviation: 200, games: 0 }, after: { rating: 1510, deviation: 190, games: 1 } }, black: { before: { rating: 1500, deviation: 200, games: 0 }, after: { rating: 1490, deviation: 190, games: 1 } } },
    clock: { base: 300, increment: 3 },
    focus: new Map([[1, f(0)], [3, f(1, 4200)]]),
  });
  assert.deepEqual(d.moves.map((m) => m.away ?? null), [f(0), null, f(1, 4200), null]);
  const result = { status: "done", players: { white: { playerId: "0xa", flag: "clean", cheatScore: 1, moves: [{ ply: 3, san: "Nf3", loss: 0, accuracy: 100 }] }, black: { playerId: "0xb", flag: "clean", cheatScore: 1, moves: [] } } };
  assert.match(moveLog(result, 3, new Map([[1, f(0)], [3, f(1, 4200)]]))[0], /Nf3 .*\[left the page 1x, 4\.2s\]/);
});
