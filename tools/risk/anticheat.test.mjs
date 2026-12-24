// node --test tools/risk/anticheat.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { analyse, connect, describe, isNews, legalPlies, moveLog, report, ServiceDown, standings, verdicts } from "./anticheat.mjs";
import { describeRating, farAbove, ownRatings, rateGames, START } from "./ratings.mjs";
import { blockAt, moveTimes, thinkingTimes } from "./times.mjs";

const A = "0xAAAA000000000000000000000000000000000001";
const B = "0xBBBB000000000000000000000000000000000002";
const game = { id: 7, white: A, black: B, result: 1, moveCount: 4, lastMoveAt: 1_800_000_000 };

test("an illegal move ends what is sent, since the contract takes moves chess doesn't", () => {
  assert.equal(legalPlies(["e2e4", "e7e5", "g1f3"]), 3);
  assert.equal(legalPlies(["e2e4", "e7e5", "e1e8"]), 2);
  assert.equal(legalPlies(["a2a4", "b7b5", "a4b5", "a7a6", "b5a6", "h7h6", "a6a7", "h6h5", "a7b8q"]), 9);
});

test("move times come from the gaps, and the first move is not read as instant", () => {
  assert.deepEqual(thinkingTimes([100, 103, 110, 111]), [3000, 3000, 7000, 1000]);
  assert.deepEqual(thinkingTimes([100]), [0]);
});

// One block a second from genesis, with the four moves of game 7 spread over several log pages.
function chain(moveBlocks, head = 5000) {
  const calls = { logs: 0 };
  return {
    calls,
    chess: A,
    public: {
      getBlock: async ({ blockNumber } = {}) => ({ number: blockNumber ?? BigInt(head), timestamp: (blockNumber ?? BigInt(head)) + 1000n }),
      getLogs: async ({ fromBlock, toBlock }) => {
        calls.logs++;
        assert.ok(toBlock - fromBlock < 100n, "range within the RPC limit");
        return moveBlocks.filter((b) => BigInt(b) >= fromBlock && BigInt(b) <= toBlock).map((b) => ({ blockNumber: BigInt(b), logIndex: 0 }));
      },
    },
  };
}

test("finds the block of a time", async () => {
  const t = chain([]);
  assert.equal(await blockAt((n) => t.public.getBlock(n === undefined ? {} : { blockNumber: n }), 3321), 2321n);
});

test("walks back through the chain for every move, and gives up cleanly", async () => {
  const t = chain([1200, 1210, 1600, 2321]);
  assert.deepEqual(await moveTimes(t, { ...game, lastMoveAt: 3321 }), [2200, 2210, 2600, 3321]);
  assert.equal(await moveTimes(chain([1200, 1210, 1600, 2321]), { ...game, lastMoveAt: 3321 }, 500n), null);
});

test("ratings: winners rise, doubt shrinks, short games and unknown results change nothing", () => {
  const g = (id, result, moveCount = 40) => ({ id, white: A, black: B, result, moveCount, lastMoveAt: id });
  const r = rateGames([g(2, 1), g(1, 1), g(3, 1, 4)]);
  assert.equal(r.get(1).white.before.rating, START.rating);
  assert.ok(r.get(1).white.after.rating > START.rating && r.get(1).black.after.rating < START.rating);
  assert.ok(r.get(2).white.after.deviation < r.get(1).white.after.deviation);
  assert.deepEqual(r.get(3).white.after, r.get(3).white.before);
  assert.equal(rateGames([g(1, 3)], new Map([[A.toLowerCase(), 1900]])).get(1).white.before.rating, 1900);
});

test("ratings agree with Glickman's published example", async () => {
  // glicko.pdf: 1500/200 beats 1400/30, loses to 1550/100 and 1700/300 in one period -> 1464/151.4.
  // Ours updates after each game, so it lands close to that, not exactly on it.
  const { update } = await import("./ratings.mjs");
  let me = { rating: 1500, deviation: 200, games: 0 };
  for (const [rating, deviation, s] of [[1400, 30, 1], [1550, 100, 0], [1700, 300, 0]]) me = update(me, { rating, deviation }, s);
  assert.ok(Math.abs(me.rating - 1464) < 12, String(me.rating));
  assert.ok(Math.abs(me.deviation - 151.4) < 3, String(me.deviation));
});

const side = (playerId, flag) => ({ playerId, flag, payout: "manual_review", cheatScore: 60, countedMoves: 20, engineMatchPct: 80, reasons: ["r"], moveCheck: { points: 31 } });

test("sends a game in order, waits for it, and reports without acting", async () => {
  const got = [];
  let polls = 0;
  const server = http.createServer((req, res) => {
    let s = "";
    req.on("data", (c) => (s += c)).on("end", () => {
      assert.equal(req.headers.authorization, "Bearer k");
      got.push([req.method, decodeURIComponent(req.url), s ? JSON.parse(s) : null]);
      if (req.url.startsWith("/v1/players/")) return res.end(JSON.stringify({ ...side(req.url.slice(12), req.url.includes("aaaa") ? "high" : "clean"), gamesAnalysed: 4 }));
      const done = req.method === "GET" && ++polls > 1;
      if (req.method === "GET") assert.match(req.url, /\?include=moves$/, "asks for the move-by-move table");
      res.end(JSON.stringify(done ? { status: "done", players: { white: side(A.toLowerCase(), "hold"), black: side(B.toLowerCase(), "clean") } } : { status: "analysing" }));
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const ratings = rateGames([game], new Map(), 1).get(7);
  const d = describe({ contract: A, game, uci: ["e2e4", "e7e5", "g1f3", "e8e1"], stamps: [10, 12, 15, 20], ratings, clock: { base: 180, increment: 2 } });
  const call = connect({ url: `http://127.0.0.1:${server.address().port}`, key: "k" });
  const result = await analyse(call, d, { pollMs: 1 });
  const v = verdicts(result, await standings(call, result), ratings);
  server.close();
  assert.deepEqual(got.slice(0, 5).map((x) => x[1].split("/").slice(3).join("/")), ["", "0xaaaa0000:7/moves", "0xaaaa0000:7/moves", "0xaaaa0000:7/moves", "0xaaaa0000:7/end"]);
  assert.equal(got[4][2].plies, 3);
  assert.equal(got[0][2].white.rating, 1200);
  assert.deepEqual(v.map((x) => x.severity), [3, 0]);
  assert.equal(v[0].gameFlag, "hold");
  const text = report(v[0], { gameId: 7, link: "L", trial: true });
  assert.match(text, /trial/);
  assert.match(text, /over their last 4/);
  assert.match(text, /still a guess/);
  assert.match(text, /Action: none/);
  assert.match(report(v[0], { gameId: 7, link: "L", trial: true, rating: "1480 ± 95" }), /From our games alone: 1480 ± 95/);
});

test("the log has a line for every move, in order, then each side's verdict", () => {
  const m = (ply, san, extra = {}) => ({ ply, san, best: san, loss: 0, accuracy: 100, timeMs: 1500, humanPct: 40, ...extra });
  const result = {
    status: "done",
    players: {
      white: { ...side(A.toLowerCase(), "clean"), cheatScore: 4, playingLevel: { text: "1650-1800" }, moves: [m(1, "e4", { book: true }), m(3, "Nf3", { best: "Bc4", loss: 35, accuracy: 81, top1: false })] },
      black: { ...side(B.toLowerCase(), "watch"), moves: [m(2, "e5", { book: true }), m(4, "Nc6", { top1: true, unnatural: "Unusual" })] },
    },
  };
  const lines = moveLog(result, 7);
  assert.deepEqual(lines.slice(0, 4).map((l) => l.split(" ").slice(2, 4).join(" ")), ["1. e4", "1... e5", "2. Nf3", "2... Nc6"]);
  assert.match(lines[2], /\(engine: Bc4\) loss 35 accuracy 81 1\.5s human 40%$/);
  assert.match(lines[3], /\[engine's first choice, unusual\]$/);
  assert.match(lines[4], /white 0xaaaa.*: clean, cheat score 4\/100, 80% engine moves over 20 counted, moves look like 1650-1800/);
  assert.match(lines[5], /black .*: watch/);
  assert.deepEqual(moveLog({ status: "aborted" }, 9), ["game 9: aborted"]);
});

test("a rating from our games, settling over the games, beside the chess.com one", () => {
  const C = "0x" + "c".repeat(40);
  // A linked a 1100 chess.com account but keeps beating B and C, who are 1200 and 1250 on chess.com.
  const games = Array.from({ length: 30 }, (_, i) => ({ id: i, white: A, black: i % 2 ? B : C, result: 1, moveCount: 40, lastMoveAt: 1000 + i }));
  const seeds = new Map([[A.toLowerCase(), 1100], [B.toLowerCase(), 1200], [C.toLowerCase(), 1250]]);
  const a = ownRatings(games, seeds).get(A.toLowerCase());
  assert.equal(a.games, 30);
  assert.ok(a.rating > 1600 && a.deviation <= 130, JSON.stringify(a));
  assert.ok(Math.abs(ownRatings(games, new Map([[A.toLowerCase(), 2500], ...[...seeds].slice(1)])).get(A.toLowerCase()).rating - a.rating) < 1, "their own chess.com rating doesn't steer it");
  assert.match(describeRating(a, 1100), /^\d+ ± \d+ over 30 game\(s\), settled; chess.com 1100 \(\+\d+\)$/);
  const early = ownRatings(games.slice(0, 2), seeds).get(A.toLowerCase());
  assert.match(describeRating(early, null), /still settling; no chess.com account linked$/);
  assert.equal(describeRating(undefined, 1500), "no rated games here yet; chess.com 1500");
  assert.ok(farAbove(a, 1100), "settled and far above chess.com");
  assert.ok(!farAbove(a, Math.round(a.rating) - 100), "close to it");
  assert.ok(!farAbove(a, null), "nothing to compare with");
  assert.ok(!farAbove(early, 500), "not settled yet");
});

test("a service that is off, broken or refusing the key is down, not a verdict", async () => {
  await assert.rejects(connect({ url: "http://127.0.0.1:1", key: "k" })("GET", "/"), ServiceDown);
  const server = http.createServer((_q, res) => (res.writeHead(401), res.end("{}")));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  await assert.rejects(connect({ url: `http://127.0.0.1:${server.address().port}`, key: "bad" })("GET", "/"), ServiceDown);
  server.close();
});

test("an account's standing counts even when the game looks clean, and is reported once until it worsens", () => {
  const ratings = rateGames([game], new Map(), 1).get(7);
  const result = { status: "done", players: { white: side(A, "clean"), black: side(B, "clean") } };
  const [w] = verdicts(result, { white: { ...side(A, "hold"), games: 4 }, black: side(B, "clean") }, ratings);
  assert.deepEqual([w.flag, w.scope, w.severity], ["hold", "account", 2]);
  assert.equal(isNews(w), true);
  assert.equal(isNews(w, 1), true);
  assert.equal(isNews(w, 2), false);
  assert.equal(isNews({ ...w, gameFlag: "hold" }, 2), true);
  assert.equal(isNews({ ...w, severity: 0 }), false);
});
