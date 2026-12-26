const { expect } = require("chai");
const hre = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-toolbox-viem/network-helpers");
const { parseUnits, parseEther, getAddress, zeroAddress, keccak256, toHex } = require("viem");
const { Chess } = require("chess.js");

const usd = (n) => parseUnits(String(n), 6);
const STAKE = usd(10);
const TIMEOUT = 3600n;

const PROMO = { n: 2, b: 3, r: 4, q: 5 };
const TYPE_CHAR = ["", "p", "n", "b", "r", "q", "k"];

const squareIndex = (sq) => (Number(sq[1]) - 1) * 8 + (sq.charCodeAt(0) - 97);
const encodeMove = (m) => squareIndex(m.from) | (squareIndex(m.to) << 6) | ((m.promotion ? PROMO[m.promotion] : 0) << 12);

/** Contract board (64 x 4 bits) -> same shape as chess.js board() output. */
function decodeBoard(board) {
  const rows = [];
  for (let rank = 7; rank >= 0; rank--) {
    const row = [];
    for (let file = 0; file < 8; file++) {
      const nibble = Number((board >> BigInt((rank * 8 + file) * 4)) & 0xfn);
      row.push(nibble === 0 ? null : { type: TYPE_CHAR[nibble & 7], color: nibble & 8 ? "b" : "w" });
    }
    rows.push(row);
  }
  return rows;
}
const simplify = (b) => b.map((r) => r.map((p) => (p ? p.color + p.type : null)));

/** Deterministic PRNG so random games are reproducible. */
function rng(seed) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

async function deployFixture() {
  const [owner, white, black, stranger, whiteKey, blackKey] = await hre.viem.getWalletClients();
  const link = await hre.viem.deployContract("MockUSD");
  const chess = await hre.viem.deployContract("DegenChess", [link.address, TIMEOUT]);
  for (const w of [white, black, stranger]) {
    await link.write.mint([w.account.address, usd(1000)]);
    await link.write.approve([chess.address, usd(1000)], { account: w.account });
  }
  const as = (wallet) => ({ account: wallet.account });
  return { owner, white, black, stranger, whiteKey, blackKey, link, chess, as };
}

async function activeGameFixture() {
  const f = await deployFixture();
  await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white));
  await f.chess.write.joinGame([0n, zeroAddress], f.as(f.black));
  return f;
}

async function playSan(f, sans, game = new Chess()) {
  for (const san of sans) {
    const m = game.move(san);
    await f.chess.write.makeMove([0n, encodeMove(m)], f.as(m.color === "w" ? f.white : f.black));
  }
  return game;
}

const gameInfo = async (chess, id = 0n) => {
  const [white, black, stake, whiteBalance, blackBalance, status, result, drawOfferedBy, lastMoveAt, moveCount] =
    await chess.read.getGame([id]);
  return { white, black, stake, whiteBalance, blackBalance, status, result, drawOfferedBy, lastMoveAt, moveCount };
};

describe("DegenChess", () => {
  describe("lifecycle", () => {
    it("creates, joins and escrows both stakes", async () => {
      const f = await loadFixture(activeGameFixture);
      const g = await gameInfo(f.chess);
      expect(g.white).to.equal(getAddress(f.white.account.address));
      expect(g.black).to.equal(getAddress(f.black.account.address));
      expect(g.status).to.equal(2); // Active
      expect(await f.link.read.balanceOf([f.chess.address])).to.equal(STAKE * 2n);
    });

    it("lets the creator cancel an unjoined game for a full refund", async () => {
      const f = await loadFixture(deployFixture);
      const before = await f.link.read.balanceOf([f.white.account.address]);
      await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white));
      await expect(f.chess.write.cancelGame([0n], f.as(f.black))).to.be.rejectedWith("NotPlayer");
      await f.chess.write.cancelGame([0n], f.as(f.white));
      expect(await f.link.read.balanceOf([f.white.account.address])).to.equal(before);
      await expect(f.chess.write.joinGame([0n, zeroAddress], f.as(f.black))).to.be.rejectedWith("WrongStatus");
    });

    it("rejects joining your own game, a full game, or a tiny stake", async () => {
      const f = await loadFixture(deployFixture);
      await expect(f.chess.write.createGame([1n, zeroAddress, 0, 0], f.as(f.white))).to.be.rejectedWith("InvalidStake");
      await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white));
      await expect(f.chess.write.joinGame([0n, zeroAddress], f.as(f.white))).to.be.rejectedWith("NotPlayer");
      await f.chess.write.joinGame([0n, zeroAddress], f.as(f.black));
      await expect(f.chess.write.joinGame([0n, zeroAddress], f.as(f.stranger))).to.be.rejectedWith("WrongStatus");
    });
  });

  describe("moves", () => {
    it("enforces turn order and piece ownership", async () => {
      const f = await loadFixture(activeGameFixture);
      const e4 = encodeMove({ from: "e2", to: "e4" });
      await expect(f.chess.write.makeMove([0n, e4], f.as(f.black))).to.be.rejectedWith("NotYourTurn");
      await expect(f.chess.write.makeMove([0n, e4], f.as(f.stranger))).to.be.rejectedWith("NotYourTurn");
      // White trying to move a black pawn / an empty square.
      await expect(
        f.chess.write.makeMove([0n, encodeMove({ from: "e7", to: "e5" })], f.as(f.white))
      ).to.be.rejectedWith("InvalidMove");
      await expect(
        f.chess.write.makeMove([0n, encodeMove({ from: "e4", to: "e5" })], f.as(f.white))
      ).to.be.rejectedWith("InvalidMove");
      await f.chess.write.makeMove([0n, e4], f.as(f.white));
      await expect(f.chess.write.makeMove([0n, e4], f.as(f.white))).to.be.rejectedWith("NotYourTurn");
    });

    it("tracks en passant, promotion, castling and captures exactly like chess.js", async () => {
      const f = await loadFixture(activeGameFixture);
      const game = await playSan(
        f,
        "e4 a6 e5 d5 exd6 Nf6 dxc7 Qd7 cxb8=Q Rxb8 Nc3 b5 d3 e6 Be3 Bc5 Qd2 O-O O-O-O Bxe3 Qxe3 Qd4 Qxd4".split(" ")
      );
      expect(simplify(decodeBoard(await f.chess.read.getBoard([0n])))).to.deep.equal(simplify(game.board()));

      // Balances: white captured d-pawn (ep), c-pawn, b8 knight, bishop, queen; black captured the promoted queen and a bishop.
      const g = await gameInfo(f.chess);
      expect(g.whiteBalance + g.blackBalance).to.equal(STAKE * 2n);
      const v = (w) => (STAKE * w) / 39n;
      const whiteGain = v(1n) + v(1n) + v(3n) + v(3n) + v(9n);
      const blackGain = v(9n) + v(3n);
      expect(g.whiteBalance).to.equal(STAKE + whiteGain - blackGain);
    });

    it("stays in sync with chess.js over random legal games", async function () {
      this.timeout(120_000);
      for (let seed = 1; seed <= 6; seed++) {
        const f = await deployFixture();
        await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white));
        await f.chess.write.joinGame([0n, zeroAddress], f.as(f.black));
        const rand = rng(seed * 7919);
        const game = new Chess();
        for (let ply = 0; ply < 200 && !game.isGameOver(); ply++) {
          const moves = game.moves({ verbose: true });
          // Prefer captures/promotions so the test exercises the accounting paths.
          const spicy = moves.filter((m) => m.captured || m.promotion);
          const pool = spicy.length && rand() < 0.6 ? spicy : moves;
          const m = pool[Math.floor(rand() * pool.length)];
          game.move(m);
          await f.chess.write.makeMove([0n, encodeMove(m)], f.as(m.color === "w" ? f.white : f.black));
          if (m.captured) {
            const before = await gameInfo(f.chess, 0n);
            const moverBalance = m.color === "w" ? before.whiteBalance : before.blackBalance;
            expect(moverBalance > 0n).to.equal(true);
            expect(before.whiteBalance + before.blackBalance).to.equal(STAKE * 2n);
          }
        }
        expect(simplify(decodeBoard(await f.chess.read.getBoard([0n]))), `seed ${seed}`).to.deep.equal(
          simplify(game.board())
        );
        const g = await gameInfo(f.chess);
        expect(g.whiteBalance + g.blackBalance).to.equal(STAKE * 2n);

        // Settle and make sure every token leaves the contract.
        await f.chess.write.resign([0n], f.as(game.turn() === "w" ? f.white : f.black));
        const after = await gameInfo(f.chess);
        if (after.whiteBalance > 0n) await f.chess.write.withdraw([0n], f.as(f.white));
        if (after.blackBalance > 0n) await f.chess.write.withdraw([0n], f.as(f.black));
        await f.chess.write.withdrawFees(f.as(f.owner));
        expect(await f.link.read.balanceOf([f.chess.address]), `seed ${seed}`).to.equal(0n);
      }
    });
  });

  describe("tournaments", () => {
    const DAY = 24 * 60 * 60;
    async function leagueFixture() {
      const f = await activeGameFixture();
      const t = await hre.viem.deployContract("Tournaments", [f.chess.address]);
      for (const w of [f.white, f.black, f.stranger]) await f.link.write.approve([t.address, usd(1000)], { account: w.account });
      const balance = (w) => f.link.read.balanceOf([w.account.address]);
      // One finished game between two players; `winner` resigns for the other side, or "draw".
      const play = async (white, black, outcome) => {
        const id = await f.chess.read.gameCount();
        await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(white));
        await f.chess.write.joinGame([id, zeroAddress], f.as(black));
        if (outcome === "draw") {
          await f.chess.write.offerDraw([id], f.as(white));
          await f.chess.write.acceptDraw([id], f.as(black));
        } else await f.chess.write.resign([id], f.as(outcome === white ? black : white));
        return id;
      };
      return { ...f, t, balance, play };
    }

    it("without an entry fee it is only a register and holds no money", async () => {
      const f = await loadFixture(leagueFixture);
      await expect(f.t.write.create(["ab", STAKE, 300, 3, 0n, 0, 0], f.as(f.white))).to.be.rejectedWith("InvalidName");
      await f.t.write.create(["Friday blitz", STAKE, 300, 3, 0n, 0, 0], f.as(f.white));
      await expect(f.t.write.join([0n], f.as(f.white))).to.be.rejectedWith("AlreadyJoined");
      await expect(f.t.write.start([0n], f.as(f.white))).to.be.rejectedWith("NotEnoughPlayers");
      await f.t.write.join([0n], f.as(f.black));
      await expect(f.t.write.start([0n], f.as(f.black))).to.be.rejectedWith("NotHost");
      await f.t.write.start([0n], f.as(f.white));
      await expect(f.t.write.join([0n], f.as(f.stranger))).to.be.rejectedWith("AlreadyStarted");
      const [host, name, stake, , , , firstGameId, started, players] = await f.t.read.get([0n]);
      expect(host.toLowerCase()).to.equal(f.white.account.address.toLowerCase());
      expect(name).to.equal("Friday blitz");
      expect(stake).to.equal(STAKE);
      expect(started).to.equal(true);
      expect(firstGameId).to.equal(1n); // one game existed before it started
      expect(players.length).to.equal(2);
      expect(await f.link.read.balanceOf([f.t.address])).to.equal(0n);
      await expect(f.t.write.settle([0n, []], f.as(f.white))).to.be.rejectedWith("NoPrizePool");
    });

    it("pays the pot by points: top three 50/30/20, ties sharing their places", async () => {
      const f = await loadFixture(leagueFixture);
      const fee = usd(10);
      await expect(f.t.write.create(["Cup", STAKE, 0, 0, fee, 1, 60], f.as(f.white))).to.be.rejectedWith("InvalidPrize"); // too short
      await f.t.write.create(["Cup", STAKE, 0, 0, fee, 1, DAY], f.as(f.white));
      await f.t.write.join([0n], f.as(f.black));
      await f.t.write.join([0n], f.as(f.stranger));
      expect(await f.link.read.balanceOf([f.t.address])).to.equal(fee * 3n);
      const early = await f.play(f.white, f.black, f.white); // before the start: never counts
      await f.t.write.start([0n], f.as(f.white));
      await expect(f.t.write.record([0n, early], f.as(f.white))).to.be.rejectedWith("GameDoesNotCount");

      const g1 = await f.play(f.white, f.black, f.white); // white beats black
      const g2 = await f.play(f.stranger, f.white, f.white); // white beats stranger
      await expect(f.t.write.settle([0n, [g1, g2]], f.as(f.black))).to.be.rejectedWith("TooEarly");
      const g3 = await f.play(f.black, f.stranger, "draw");
      const again = await f.play(f.black, f.white, f.black); // a second game between a recorded pair
      await f.t.write.record([0n, g1], f.as(f.stranger)); // anyone may record
      await expect(f.t.write.record([0n, again], f.as(f.black))).to.be.rejectedWith("GameDoesNotCount");

      const before = [await f.balance(f.white), await f.balance(f.black), await f.balance(f.stranger)];
      await f.t.write.settle([0n, [g1, g2, g3, again]], f.as(f.black));
      for (const w of [f.white, f.black, f.stranger]) await f.t.write.claimPrizes(f.as(w));
      await expect(f.t.write.claimPrizes(f.as(f.white))).to.be.rejectedWith("NothingToClaim");
      const pot = fee * 3n;
      expect((await f.balance(f.white)) - before[0]).to.equal(pot / 2n); // 4 points: first, 50%
      expect((await f.balance(f.black)) - before[1]).to.equal(pot / 4n); // level on 1 point: (30% + 20%) / 2
      expect((await f.balance(f.stranger)) - before[2]).to.equal(pot / 4n);
      expect(await f.link.read.balanceOf([f.t.address])).to.equal(0n);
      await expect(f.t.write.settle([0n, []], f.as(f.white))).to.be.rejectedWith("Closed");
      const prize = await f.t.read.getPrize([0n]);
      expect(prize[4]).to.equal(true); // settled
      expect(prize[6]).to.equal(3); // every pairing recorded
    });

    it("winner takes all; after the deadline it pays on the results so far", async () => {
      const f = await loadFixture(leagueFixture);
      const fee = usd(5);
      await f.t.write.create(["Sprint", STAKE, 0, 0, fee, 0, DAY], f.as(f.white));
      await f.t.write.join([0n], f.as(f.black));
      await f.t.write.join([0n], f.as(f.stranger));
      await f.t.write.start([0n], f.as(f.white));
      const g1 = await f.play(f.black, f.stranger, f.black); // the only game that gets played
      await expect(f.t.write.settle([0n, [g1]], f.as(f.white))).to.be.rejectedWith("TooEarly");
      await time.increase(DAY + 1);
      const before = await f.balance(f.black);
      await f.t.write.settle([0n, [g1]], f.as(f.white));
      expect(await f.t.read.claimable([f.black.account.address])).to.equal(fee * 3n);
      await f.t.write.claimPrizes(f.as(f.black));
      expect((await f.balance(f.black)) - before).to.equal(fee * 3n);
    });

    it("prizes wait out the winner's payout hold and a freeze; entry fees obey stake limits", async () => {
      const f = await loadFixture(leagueFixture);
      const fee = usd(5);
      await f.chess.write.setTierPolicy([0, usd(100), 6 * 3600], f.as(f.owner));
      await f.t.write.create(["Held", STAKE, 0, 0, fee, 0, DAY], f.as(f.white));
      await f.t.write.join([0n], f.as(f.black));
      // A frozen account cannot pay an entry fee.
      const now = BigInt(await time.latest());
      await f.chess.write.freeze([f.stranger.account.address, now + 3600n], f.as(f.owner));
      await expect(f.t.write.join([0n], f.as(f.stranger))).to.be.rejectedWith("StakeNotAllowed");
      await f.t.write.start([0n], f.as(f.white));
      const g1 = await f.play(f.white, f.black, f.white);
      await time.increase(DAY + 1);
      await f.t.write.settle([0n, [g1]], f.as(f.white));
      await expect(f.t.write.claimPrizes(f.as(f.white))).to.be.rejectedWith("PrizeHeld");
      await time.increase(6 * 3600);
      await f.t.write.claimPrizes(f.as(f.white));
      expect(await f.link.read.balanceOf([f.t.address])).to.equal(0n);

      // Above a tier cap, or a player's own limit, the entry fee is refused.
      await f.chess.write.setTierPolicy([0, usd(4), 0], f.as(f.owner));
      await expect(f.t.write.create(["Capped", STAKE, 0, 0, fee, 0, DAY], f.as(f.white))).to.be.rejectedWith("StakeNotAllowed");
    });

    it("leaving or cancelling before the start refunds the entry fee", async () => {
      const f = await loadFixture(leagueFixture);
      const fee = usd(5);
      const start = [await f.balance(f.white), await f.balance(f.black), await f.balance(f.stranger)];
      await f.t.write.create(["Maybe", STAKE, 0, 0, fee, 0, DAY], f.as(f.white));
      await f.t.write.join([0n], f.as(f.black));
      await f.t.write.join([0n], f.as(f.stranger));
      await expect(f.t.write.leave([0n], f.as(f.white))).to.be.rejectedWith("HostCannotLeave");
      await f.t.write.leave([0n], f.as(f.black));
      expect(await f.balance(f.black)).to.equal(start[1]);
      await expect(f.t.write.cancel([0n], f.as(f.stranger))).to.be.rejectedWith("NotHost");
      await f.t.write.cancel([0n], f.as(f.white));
      expect(await f.balance(f.white)).to.equal(start[0]);
      expect(await f.balance(f.stranger)).to.equal(start[2]);
      expect(await f.link.read.balanceOf([f.t.address])).to.equal(0n);
      await expect(f.t.write.join([0n], f.as(f.black))).to.be.rejectedWith("Closed");
    });
  });

  describe("choosing a side", () => {
    async function openAs(f, side) {
      await f.chess.write.createGameAs([STAKE, zeroAddress, 0, 0, side], f.as(f.white));
      await f.chess.write.joinGame([1n, zeroAddress], f.as(f.black));
      return gameInfo(f.chess, 1n);
    }
    it("the creator can play black: the joiner gets white and moves first", async () => {
      const f = await loadFixture(activeGameFixture);
      const g = await openAs(f, 1);
      expect(g.white.toLowerCase()).to.equal(f.black.account.address.toLowerCase());
      expect(g.black.toLowerCase()).to.equal(f.white.account.address.toLowerCase());
      await expect(f.chess.write.makeMove([1n, encodeMove({ from: "e2", to: "e4" })], f.as(f.white))).to.be.rejectedWith("NotYourTurn");
      await f.chess.write.makeMove([1n, encodeMove({ from: "e2", to: "e4" })], f.as(f.black));
      expect(await f.chess.read.getCreatorSide([1n])).to.equal(1);
    });
    it("white is the default, random seats someone, and a bad side is refused", async () => {
      const f = await loadFixture(activeGameFixture);
      const g = await openAs(f, 0);
      expect(g.white.toLowerCase()).to.equal(f.white.account.address.toLowerCase());
      await expect(f.chess.write.createGameAs([STAKE, zeroAddress, 0, 0, 3], f.as(f.white))).to.be.rejectedWith("InvalidSide");
      await f.chess.write.createGameAs([STAKE, zeroAddress, 0, 0, 2], f.as(f.white));
      await f.chess.write.joinGame([2n, zeroAddress], f.as(f.black));
      const r = await gameInfo(f.chess, 2n);
      const seats = [r.white, r.black].map((a) => a.toLowerCase()).sort();
      expect(seats).to.deep.equal([f.white.account.address, f.black.account.address].map((a) => a.toLowerCase()).sort());
    });
  });

  describe("settlement", () => {
    it("pays the winner, lets the loser keep their capture gains, and takes a 2.5% fee", async () => {
      const f = await loadFixture(activeGameFixture);
      // White wins a pawn and a knight; black wins a knight.
      await playSan(f, "e4 d5 exd5 Nf6 Nc3 Nxd5 Nxd5 Qxd5".split(" "));
      // white captured: p(1) + n(3); black captured: n(3); black's queen then took the knight: n(3)
      const v = (w) => (STAKE * w) / 39n;
      const blackGains = v(3n) + v(3n);
      await f.chess.write.resign([0n], f.as(f.white)); // black wins

      const total = STAKE * 2n;
      const fee = (total * 25n) / 1000n;
      const g = await gameInfo(f.chess);
      expect(g.status).to.equal(3); // Finished
      expect(g.result).to.equal(2); // BlackWins
      const whiteGains = v(1n) + v(3n);
      expect(g.whiteBalance).to.equal((whiteGains * (total - fee)) / total);
      expect(g.whiteBalance + g.blackBalance + fee <= total).to.equal(true);
      expect(blackGains > 0n).to.equal(true);

      // Fees accrue in the contract and only the owner can pull them.
      expect(await f.chess.read.accruedFees()).to.equal(total - g.whiteBalance - g.blackBalance);
      await expect(f.chess.write.withdrawFees(f.as(f.white))).to.be.rejectedWith("NotOwner");
      await f.chess.write.withdrawFees(f.as(f.owner));
      const ownerBal = await f.link.read.balanceOf([f.owner.account.address]);
      expect(ownerBal).to.equal(total - g.whiteBalance - g.blackBalance);
      expect(ownerBal - fee <= 1n).to.equal(true);

      await f.chess.write.withdraw([0n], f.as(f.white));
      await f.chess.write.withdraw([0n], f.as(f.black));
      await expect(f.chess.write.withdraw([0n], f.as(f.black))).to.be.rejectedWith("NothingToWithdraw");
      await expect(f.chess.write.withdraw([0n], f.as(f.stranger))).to.be.rejectedWith("NothingToWithdraw");
      expect(await f.link.read.balanceOf([f.chess.address])).to.equal(0n);
    });

    it("regression: ending after heavy captures never reverts (old contract underflowed)", async () => {
      const f = await loadFixture(activeGameFixture);
      await playSan(f, "e4 d5 exd5 Qxd5 Nc3 Qxg2 Bxg2 Bh3 Bxh3 Nc6 Bd7+ Kxd7 Qg4+ e6 Qxg7 Bxg7".split(" "));
      await f.chess.write.resign([0n], f.as(f.black));
      const g = await gameInfo(f.chess);
      expect(g.result).to.equal(1); // WhiteWins
      await f.chess.write.withdraw([0n], f.as(f.white));
      if (g.blackBalance > 0n) await f.chess.write.withdraw([0n], f.as(f.black));
      await f.chess.write.withdrawFees(f.as(f.owner));
      expect(await f.link.read.balanceOf([f.chess.address])).to.equal(0n);
    });

    it("draw by agreement keeps capture-adjusted balances", async () => {
      const f = await loadFixture(activeGameFixture);
      await expect(f.chess.write.acceptDraw([0n], f.as(f.black))).to.be.rejectedWith("NoDrawOffer");
      await f.chess.write.offerDraw([0n], f.as(f.white));
      await expect(f.chess.write.acceptDraw([0n], f.as(f.white))).to.be.rejectedWith("NoDrawOffer");
      await expect(f.chess.write.offerDraw([0n], f.as(f.stranger))).to.be.rejectedWith("NotPlayer");
      await f.chess.write.acceptDraw([0n], f.as(f.black));
      const g = await gameInfo(f.chess);
      expect(g.result).to.equal(3); // Draw
      expect(g.whiteBalance).to.equal(g.blackBalance);
    });

    it("keeps each player's record: results and money won, for the leaderboard", async () => {
      const f = await loadFixture(activeGameFixture);
      expect(await f.chess.read.playerCount()).to.equal(0n);
      await f.chess.write.resign([0n], f.as(f.black)); // white wins
      const g = await gameInfo(f.chess);
      const [players, records] = await f.chess.read.getPlayers([0n, 10n]);
      expect(players.map((p) => p.toLowerCase())).to.deep.equal([f.white.account.address, f.black.account.address].map((p) => p.toLowerCase()));
      expect(records[0].wins).to.equal(1);
      expect(records[0].net).to.equal(g.whiteBalance - STAKE);
      expect(records[1].losses).to.equal(1);
      expect(records[1].net).to.equal(g.blackBalance - STAKE); // negative: the stake lost
      expect(await f.chess.read.playerCount()).to.equal(2n);
      expect((await f.chess.read.getPlayers([1n, 10n]))[0].length).to.equal(1); // paging
    });

    it("a draw is free: no fee, each side keeps exactly its balance", async () => {
      const f = await loadFixture(activeGameFixture);
      await playSan(f, "e4 d5 exd5 Qxd5".split(" ")); // a pawn each way
      const before = await gameInfo(f.chess);
      await f.chess.write.offerDraw([0n], f.as(f.white));
      await f.chess.write.acceptDraw([0n], f.as(f.black));
      const g = await gameInfo(f.chess);
      expect(g.whiteBalance).to.equal(before.whiteBalance);
      expect(g.blackBalance).to.equal(before.blackBalance);
      expect(await f.chess.read.accruedFees()).to.equal(0n);
    });

    it("whoever referred a player earns 20% of that player's half of the fee", async () => {
      const f = await loadFixture(activeGameFixture);
      await expect(f.chess.write.setReferrer([f.white.account.address], f.as(f.white))).to.be.rejectedWith("InvalidReferrer");
      await f.chess.write.setReferrer([f.stranger.account.address], f.as(f.white));
      await expect(f.chess.write.setReferrer([f.black.account.address], f.as(f.white))).to.be.rejectedWith("ReferrerAlreadySet");
      expect((await f.chess.read.referrerOf([f.white.account.address])).toLowerCase()).to.equal(f.stranger.account.address.toLowerCase());

      await f.chess.write.resign([0n], f.as(f.white)); // black wins; only white was referred
      const total = STAKE * 2n;
      const g = await gameInfo(f.chess);
      const fee = total - g.whiteBalance - g.blackBalance;
      const share = ((fee / 2n) * 2000n) / 10000n;
      expect(share > 0n).to.equal(true);
      expect(await f.chess.read.referralEarnings([f.stranger.account.address])).to.equal(share);
      expect(await f.chess.read.accruedFees()).to.equal(fee - share);

      await expect(f.chess.write.withdrawReferralEarnings(f.as(f.black))).to.be.rejectedWith("NothingToWithdraw");
      await f.chess.write.withdrawReferralEarnings(f.as(f.stranger));
      await f.chess.write.withdraw([0n], f.as(f.black));
      await f.chess.write.withdrawFees(f.as(f.owner));
      expect(await f.link.read.balanceOf([f.chess.address])).to.equal(0n); // every token accounted for
    });

    it("making a move declines the opponent's draw offer", async () => {
      const f = await loadFixture(activeGameFixture);
      await f.chess.write.offerDraw([0n], f.as(f.black));
      await playSan(f, ["e4"]);
      await expect(f.chess.write.acceptDraw([0n], f.as(f.white))).to.be.rejectedWith("NoDrawOffer");
    });

    it("lets the waiting player claim a win on timeout, not before", async () => {
      const f = await loadFixture(activeGameFixture);
      await playSan(f, ["e4"]); // black to move
      await expect(f.chess.write.claimTimeout([0n], f.as(f.white))).to.be.rejectedWith("TimeoutNotReached");
      await expect(f.chess.write.claimTimeout([0n], f.as(f.black))).to.be.rejectedWith("NotPlayer");
      await time.increase(Number(TIMEOUT) + 1);
      await expect(f.chess.write.claimTimeout([0n], f.as(f.black))).to.be.rejectedWith("NotPlayer");
      await f.chess.write.claimTimeout([0n], f.as(f.white));
      expect((await gameInfo(f.chess)).result).to.equal(1); // WhiteWins
    });

    it("only the owner can arbitrate, and nobody can end a game they are not in", async () => {
      const f = await loadFixture(activeGameFixture);
      await expect(f.chess.write.arbitrate([0n, 1, false], f.as(f.white))).to.be.rejectedWith("NotOwner");
      await expect(f.chess.write.resign([0n], f.as(f.stranger))).to.be.rejectedWith("NotPlayer");
      await f.chess.write.arbitrate([0n, 2, false], f.as(f.owner));
      expect((await gameInfo(f.chess)).result).to.equal(2);
      await expect(f.chess.write.makeMove([0n, encodeMove({ from: "e2", to: "e4" })], f.as(f.white))).to.be.rejectedWith(
        "WrongStatus"
      );
    });
  });
  describe("game keys", () => {
    async function keyedGameFixture() {
      const f = await deployFixture();
      await f.chess.write.createGame([STAKE, f.whiteKey.account.address, 0, 0], {
        ...f.as(f.white),
        value: parseEther("0.5"),
      });
      await f.chess.write.joinGame([0n, f.blackKey.account.address], f.as(f.black));
      return f;
    }

    it("registers keys and forwards attached MON to the key for gas", async () => {
      const f = await deployFixture();
      const client = await hre.viem.getPublicClient();
      const before = await client.getBalance({ address: f.whiteKey.account.address });
      await f.chess.write.createGame([STAKE, f.whiteKey.account.address, 0, 0], {
        ...f.as(f.white),
        value: parseEther("0.5"),
      });
      expect((await client.getBalance({ address: f.whiteKey.account.address })) - before).to.equal(parseEther("0.5"));
      expect(await client.getBalance({ address: f.chess.address })).to.equal(0n);
      const [wk, bk] = await f.chess.read.getGameKeys([0n]);
      expect(wk).to.equal(getAddress(f.whiteKey.account.address));
      expect(bk).to.equal(zeroAddress);
      // Sending MON without a key to receive it is refused rather than trapped in the contract.
      await expect(
        f.chess.write.createGame([STAKE, zeroAddress, 0, 0], { ...f.as(f.white), value: 1n })
      ).to.be.rejectedWith("GasForwardFailed");
    });

    it("lets keys play moves and draws on their player's behalf", async () => {
      const f = await loadFixture(keyedGameFixture);
      const game = new Chess();
      for (const san of ["e4", "e5"]) {
        const m = game.move(san);
        await f.chess.write.makeMove([0n, encodeMove(m)], f.as(m.color === "w" ? f.whiteKey : f.blackKey));
      }
      // A key can't move out of turn or for the other side.
      await expect(
        f.chess.write.makeMove([0n, encodeMove({ from: "d7", to: "d5" })], f.as(f.blackKey))
      ).to.be.rejectedWith("NotYourTurn");
      await f.chess.write.offerDraw([0n], f.as(f.whiteKey));
      expect((await gameInfo(f.chess)).drawOfferedBy).to.equal(getAddress(f.white.account.address));
      await f.chess.write.acceptDraw([0n], f.as(f.blackKey));
      expect((await gameInfo(f.chess)).result).to.equal(3);
    });

    it("never lets a key resign, cancel or withdraw", async () => {
      const f = await loadFixture(keyedGameFixture);
      await expect(f.chess.write.resign([0n], f.as(f.whiteKey))).to.be.rejectedWith("NotPlayer");
      await f.chess.write.resign([0n], f.as(f.black));
      await expect(f.chess.write.withdraw([0n], f.as(f.whiteKey))).to.be.rejectedWith("NothingToWithdraw");

      const f2 = await deployFixture();
      await f2.chess.write.createGame([STAKE, f2.whiteKey.account.address, 0, 0], f2.as(f2.white));
      await expect(f2.chess.write.cancelGame([0n], f2.as(f2.whiteKey))).to.be.rejectedWith("NotPlayer");
    });

    it("keys are scoped to their game, and can be rotated or revoked", async () => {
      const f = await loadFixture(keyedGameFixture);
      await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white)); // game 1, no key
      await f.chess.write.joinGame([1n, zeroAddress], f.as(f.black));
      const e4 = encodeMove({ from: "e2", to: "e4" });
      await expect(f.chess.write.makeMove([1n, e4], f.as(f.whiteKey))).to.be.rejectedWith("NotYourTurn");

      await expect(f.chess.write.setGameKey([0n, f.stranger.account.address], f.as(f.whiteKey))).to.be.rejectedWith(
        "NotPlayer"
      );
      await f.chess.write.setGameKey([0n, zeroAddress], f.as(f.white));
      await expect(f.chess.write.makeMove([0n, e4], f.as(f.whiteKey))).to.be.rejectedWith("NotYourTurn");
      await f.chess.write.setGameKey([0n, f.stranger.account.address], f.as(f.white));
      await f.chess.write.makeMove([0n, e4], f.as(f.stranger));
    });

    it("refuses a key the opponent already uses, so nobody can capture the other side's key", async () => {
      // White's key is looked up first, so White registering Black's key would make that key act for
      // White: Black's own moves would be refused and Black would lose on time.
      const f = await loadFixture(keyedGameFixture);
      await expect(f.chess.write.setGameKey([0n, f.blackKey.account.address], f.as(f.white))).to.be.rejectedWith("KeyTaken");
      await expect(f.chess.write.setGameKey([0n, f.whiteKey.account.address], f.as(f.black))).to.be.rejectedWith("KeyTaken");
      // Re-registering your own key (a top-up) is still fine.
      await f.chess.write.setGameKey([0n, f.whiteKey.account.address], { ...f.as(f.white), value: 1n });
      const game = new Chess();
      for (const san of ["e4", "e5"]) {
        const m = game.move(san);
        await f.chess.write.makeMove([0n, encodeMove(m)], f.as(m.color === "w" ? f.whiteKey : f.blackKey));
      }

      // The same at the table: a joiner who will sit as White cannot bring the creator's key.
      await f.chess.write.createGameAs([STAKE, f.whiteKey.account.address, 0, 0, 1], f.as(f.white)); // game 1, creator plays Black
      await expect(f.chess.write.joinGame([1n, f.whiteKey.account.address], f.as(f.black))).to.be.rejectedWith("KeyTaken");
      await f.chess.write.joinGame([1n, f.blackKey.account.address], f.as(f.black));
      // Seats swapped, keys followed their players: the joiner's key moves first, as White.
      await f.chess.write.makeMove([1n, encodeMove({ from: "e2", to: "e4" })], f.as(f.blackKey));
      await f.chess.write.makeMove([1n, encodeMove({ from: "e7", to: "e5" })], f.as(f.whiteKey));
    });

    it("a key that calls back while it is being paid can do nothing", async () => {
      const f = await deployFixture();
      const key = await hre.viem.deployContract("ReentrantKey", [f.chess.address]);
      // The creator asked for Black, so the joiner will sit as White and move first.
      await f.chess.write.createGameAs([STAKE, zeroAddress, 0, 0, 1], f.as(f.white));
      await key.write.aim([0n, encodeMove({ from: "e2", to: "e4" })]);
      await f.chess.write.joinGame([0n, key.address], { ...f.as(f.black), value: 1n });
      expect(await key.read.tried()).to.equal(true);
      expect(await key.read.movedDuringCall()).to.equal(false);
      expect(await key.read.offeredDuringCall()).to.equal(false);
      const g = await gameInfo(f.chess);
      expect(g.moveCount).to.equal(0n);
      expect(g.drawOfferedBy).to.equal(zeroAddress);
      expect(g.white).to.equal(getAddress(f.black.account.address)); // seated before the key was paid
    });

    it("ignores a key that is one of the players", async () => {
      const f = await deployFixture();
      await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white));
      await f.chess.write.joinGame([0n, f.white.account.address], f.as(f.black));
      const [, bk] = await f.chess.read.getGameKeys([0n]);
      expect(bk).to.equal(zeroAddress);
    });
  });
  describe("trust layer (fair play)", () => {
    const HOUR = 3600;
    const DAY = 24 * HOUR;
    const addr = (w) => w.account.address;

    it("tiers cap the stake an account can put up, on both create and join", async () => {
      const f = await loadFixture(deployFixture);
      await f.chess.write.setTierPolicy([0, usd(5), 0], f.as(f.owner));
      await f.chess.write.setTierPolicy([1, usd(50), 0], f.as(f.owner));
      await expect(f.chess.write.createGame([usd(10), zeroAddress, 0, 0], f.as(f.white))).to.be.rejectedWith("StakeAboveLimit");
      await f.chess.write.createGame([usd(5), zeroAddress, 0, 0], f.as(f.white));

      // White is promoted and opens a bigger board; black, still tier 0, cannot join it.
      await f.chess.write.setTrustTier([[addr(f.white)], 1], f.as(f.owner));
      await f.chess.write.createGame([usd(20), zeroAddress, 0, 0], f.as(f.white));
      await expect(f.chess.write.joinGame([1n, zeroAddress], f.as(f.black))).to.be.rejectedWith("StakeAboveLimit");
      await f.chess.write.joinGame([0n, zeroAddress], f.as(f.black));
      expect(await f.chess.read.limitsOf([addr(f.white)])).to.deep.equal([1, usd(50), 0, 0n]);
    });

    it("only the owner sets policies; the owner or risk operator sets tiers", async () => {
      const f = await loadFixture(deployFixture);
      await expect(f.chess.write.setTierPolicy([0, usd(5), 0], f.as(f.stranger))).to.be.rejectedWith("NotOwner");
      await expect(f.chess.write.setTierPolicy([4, usd(5), 0], f.as(f.owner))).to.be.rejectedWith("InvalidTier");
      await expect(f.chess.write.setTierPolicy([0, usd(5), 3 * DAY + 1], f.as(f.owner))).to.be.rejectedWith("InvalidHold");
      await expect(f.chess.write.setTrustTier([[addr(f.white)], 1], f.as(f.stranger))).to.be.rejectedWith("NotOwner");
      await expect(f.chess.write.setRiskOperator([addr(f.stranger)], f.as(f.stranger))).to.be.rejectedWith("NotOwner");
      await f.chess.write.setRiskOperator([addr(f.stranger)], f.as(f.owner));
      await f.chess.write.setTrustTier([[addr(f.white), addr(f.black)], 2], f.as(f.stranger));
      expect(await f.chess.read.trustTier([addr(f.black)])).to.equal(2);
      await expect(f.chess.write.setTrustTier([[addr(f.white)], 4], f.as(f.stranger))).to.be.rejectedWith("InvalidTier");
      // With no policy set, nothing is limited: the contract behaves as before.
      const [, maxStake, hold] = await f.chess.read.limitsOf([addr(f.white)]);
      expect(maxStake).to.equal(2n ** 256n - 1n);
      expect(hold).to.equal(0);
    });

    it("holds a new account's winnings for its tier's hold; a promotion releases them", async () => {
      const f = await loadFixture(activeGameFixture);
      await f.chess.write.setTierPolicy([0, usd(100), 6 * HOUR], f.as(f.owner));
      await f.chess.write.setTierPolicy([1, usd(100), 0], f.as(f.owner));
      await f.chess.write.resign([0n], f.as(f.black)); // white wins
      await expect(f.chess.write.withdraw([0n], f.as(f.white))).to.be.rejectedWith("PayoutHeld");
      await time.increase(3 * HOUR);
      await expect(f.chess.write.withdraw([0n], f.as(f.white))).to.be.rejectedWith("PayoutHeld");
      await f.chess.write.setTrustTier([[addr(f.white)], 1], f.as(f.owner));
      await f.chess.write.withdraw([0n], f.as(f.white));

      // Black's hold simply runs out.
      const at = await f.chess.read.withdrawableAt([0n, addr(f.black)]);
      expect(at > BigInt(await time.latest())).to.equal(true);
      await time.increaseTo(at);
      await expect(f.chess.write.withdraw([0n], f.as(f.black))).to.be.rejectedWith("NothingToWithdraw"); // lost, captured nothing
    });

    it("a freeze blocks staking and withdrawing, is bounded, and cannot be renewed straight away", async () => {
      const f = await loadFixture(activeGameFixture);
      await f.chess.write.resign([0n], f.as(f.black));
      const now = BigInt(await time.latest());
      await expect(f.chess.write.freeze([addr(f.white), now + BigInt(15 * DAY)], f.as(f.owner))).to.be.rejectedWith("FreezeTooLong");
      await expect(f.chess.write.freeze([addr(f.white), now], f.as(f.owner))).to.be.rejectedWith("FreezeTooLong");
      await expect(f.chess.write.freeze([addr(f.white), now + BigInt(DAY)], f.as(f.stranger))).to.be.rejectedWith("NotOwner");
      await f.chess.write.freeze([addr(f.white), now + BigInt(10 * DAY)], f.as(f.owner));

      await expect(f.chess.write.withdraw([0n], f.as(f.white))).to.be.rejectedWith("PayoutHeld");
      await expect(f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white))).to.be.rejectedWith("AccountFrozen");
      await expect(f.chess.write.withdrawReferralEarnings(f.as(f.white))).to.be.rejectedWith("AccountFrozen");
      // No stacking: a second freeze is refused until the cooldown after this one has passed.
      await expect(f.chess.write.freeze([addr(f.white), now + BigInt(12 * DAY)], f.as(f.owner))).to.be.rejectedWith("FreezeCooldown");

      await time.increase(10 * DAY);
      await f.chess.write.withdraw([0n], f.as(f.white));
      await expect(f.chess.write.freeze([addr(f.white), BigInt(await time.latest()) + BigInt(DAY)], f.as(f.owner))).to.be.rejectedWith(
        "FreezeCooldown"
      );
      await time.increase(7 * DAY);
      await f.chess.write.freeze([addr(f.white), BigInt(await time.latest()) + BigInt(DAY)], f.as(f.owner));
      await f.chess.write.unfreeze([addr(f.white)], f.as(f.owner));
      await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white));
    });

    it("penalize gives a cheater's winnings to the opponent and corrects both records", async () => {
      const f = await loadFixture(activeGameFixture);
      await f.chess.write.setTierPolicy([0, usd(100), DAY], f.as(f.owner));
      await playSan(f, "e4 d5 exd5 Qxd5".split(" ")); // a pawn each way
      await f.chess.write.resign([0n], f.as(f.black)); // white "wins" (say, with an engine)
      const before = await gameInfo(f.chess);
      expect(before.result).to.equal(1);

      await expect(f.chess.write.penalize([0n, addr(f.stranger)], f.as(f.owner))).to.be.rejectedWith("NotPlayer");
      await expect(f.chess.write.penalize([0n, addr(f.white)], f.as(f.stranger))).to.be.rejectedWith("NotOwner");
      await f.chess.write.penalize([0n, addr(f.white)], f.as(f.owner));
      await expect(f.chess.write.penalize([0n, addr(f.black)], f.as(f.owner))).to.be.rejectedWith("AlreadyPenalized");

      const after = await gameInfo(f.chess);
      expect(after.result).to.equal(2); // BlackWins
      expect(after.whiteBalance).to.equal(0n);
      expect(after.blackBalance).to.equal(before.whiteBalance + before.blackBalance);
      const [ww, wd, wl, wnet] = await f.chess.read.stats([addr(f.white)]);
      const [bw, bd, bl, bnet] = await f.chess.read.stats([addr(f.black)]);
      expect([ww, wd, wl]).to.deep.equal([0, 0, 1]);
      expect([bw, bd, bl]).to.deep.equal([1, 0, 0]);
      expect(wnet).to.equal(-STAKE);
      expect(bnet).to.equal(after.blackBalance - STAKE);

      await time.increase(DAY);
      await expect(f.chess.write.withdraw([0n], f.as(f.white))).to.be.rejectedWith("NothingToWithdraw");
      await f.chess.write.withdraw([0n], f.as(f.black));
      await f.chess.write.withdrawFees(f.as(f.owner));
      expect(await f.link.read.balanceOf([f.chess.address])).to.equal(0n);
    });

    it("if the victim already withdrew, the penalty is a credit they can withdraw", async () => {
      const f = await loadFixture(activeGameFixture);
      await playSan(f, "e4 d5 exd5 Qxd5".split(" "));
      await f.chess.write.offerDraw([0n], f.as(f.white));
      await f.chess.write.acceptDraw([0n], f.as(f.black)); // a draw: no hold policy set, black withdraws at once
      await f.chess.write.withdraw([0n], f.as(f.black));
      const g = await gameInfo(f.chess);
      await f.chess.write.penalize([0n, addr(f.white)], f.as(f.owner));
      expect(await f.chess.read.credits([addr(f.black)])).to.equal(g.whiteBalance);
      const [, bd, , ] = await f.chess.read.stats([addr(f.black)]);
      expect(bd).to.equal(0);
      await f.chess.write.withdrawCredit(f.as(f.black));
      await expect(f.chess.write.withdrawCredit(f.as(f.black))).to.be.rejectedWith("NothingToWithdraw");
      expect(await f.link.read.balanceOf([f.chess.address])).to.equal(0n);
    });

    it("cannot penalize a cheater whose money has already left, or a game still being played", async () => {
      const f = await loadFixture(activeGameFixture);
      await expect(f.chess.write.penalize([0n, addr(f.white)], f.as(f.owner))).to.be.rejectedWith("WrongStatus");
      await f.chess.write.resign([0n], f.as(f.black));
      await f.chess.write.withdraw([0n], f.as(f.white));
      await expect(f.chess.write.penalize([0n, addr(f.white)], f.as(f.owner))).to.be.rejectedWith("WrongStatus");
    });
  });

  describe("responsible play and launch caps (v10)", () => {
    const addr = (w) => w.account.address;

    it("a player's own stake limit applies at once when lowered and only after a day when raised", async () => {
      const f = await loadFixture(deployFixture);
      await f.chess.write.setSelfStakeLimit([usd(5)], f.as(f.white));
      await expect(f.chess.write.createGame([usd(10), zeroAddress, 0, 0], f.as(f.white))).to.be.rejectedWith("AboveSelfLimit");
      await f.chess.write.createGame([usd(5), zeroAddress, 0, 0], f.as(f.white));
      // Raising waits; lowering further is immediate and cancels the pending raise.
      await f.chess.write.setSelfStakeLimit([usd(50)], f.as(f.white));
      let [cap, pending] = await f.chess.read.selfLimitsOf([addr(f.white)]);
      expect([cap, pending]).to.deep.equal([usd(5), usd(50)]);
      await expect(f.chess.write.createGame([usd(10), zeroAddress, 0, 0], f.as(f.white))).to.be.rejectedWith("AboveSelfLimit");
      await time.increase(24 * 3600);
      await f.chess.write.createGame([usd(10), zeroAddress, 0, 0], f.as(f.white));
      [cap] = await f.chess.read.selfLimitsOf([addr(f.white)]);
      expect(cap).to.equal(usd(50));
      // Removing the limit (0) also waits a day.
      await f.chess.write.setSelfStakeLimit([0n], f.as(f.white));
      [cap] = await f.chess.read.selfLimitsOf([addr(f.white)]);
      expect(cap).to.equal(usd(50));
      // The joiner's own limit counts too.
      await f.chess.write.setSelfStakeLimit([usd(1)], f.as(f.black));
      await expect(f.chess.write.joinGame([0n, zeroAddress], f.as(f.black))).to.be.rejectedWith("AboveSelfLimit");
    });

    it("self-exclusion stops staking, can be extended but never shortened, and leaves withdrawals alone", async () => {
      const f = await loadFixture(activeGameFixture);
      await f.chess.write.resign([0n], f.as(f.black));
      const now = BigInt(await time.latest());
      await expect(f.chess.write.selfExclude([now], f.as(f.white))).to.be.rejectedWith("InvalidExclusion");
      await f.chess.write.selfExclude([now + 30n * 86400n], f.as(f.white));
      await expect(f.chess.write.selfExclude([now + 86400n], f.as(f.white))).to.be.rejectedWith("InvalidExclusion");
      await expect(f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white))).to.be.rejectedWith("SelfExcludedUntil");
      expect(await f.chess.read.stakeAllowed([addr(f.white), 1n])).to.equal(false);
      await f.chess.write.withdraw([0n], f.as(f.white));
      await f.chess.write.selfExclude([now + 60n * 86400n], f.as(f.white));
      await time.increase(60 * 86400);
      await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white));
    });

    it("the owner can cap the total the contract holds", async () => {
      const f = await loadFixture(deployFixture);
      await expect(f.chess.write.setMaxTotalHeld([usd(15)], f.as(f.white))).to.be.rejectedWith("NotOwner");
      await f.chess.write.setMaxTotalHeld([usd(15)], f.as(f.owner));
      await f.chess.write.createGame([usd(10), zeroAddress, 0, 0], f.as(f.white));
      await expect(f.chess.write.joinGame([0n, zeroAddress], f.as(f.black))).to.be.rejectedWith("ContractFull");
      await f.chess.write.setMaxTotalHeld([usd(20)], f.as(f.owner));
      await f.chess.write.joinGame([0n, zeroAddress], f.as(f.black));
    });
  });

  describe("fees (v11)", () => {
    const addr = (w) => w.account.address;

    it("the owner sets the game fee within a 20% cap; each game keeps the fee it was created with", async () => {
      const f = await loadFixture(deployFixture);
      await expect(f.chess.write.setFee([500], f.as(f.white))).to.be.rejectedWith("NotOwner");
      await expect(f.chess.write.setFee([2001], f.as(f.owner))).to.be.rejectedWith("FeeTooHigh");
      await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white)); // game 0 at 2.5%
      await f.chess.write.setFee([1300], f.as(f.owner)); // 13% from now on
      await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white)); // game 1 at 13%
      expect(await f.chess.read.getFee([0n])).to.equal(250);
      expect(await f.chess.read.getFee([1n])).to.equal(1300);
      for (const id of [0n, 1n]) {
        await f.chess.write.joinGame([id, zeroAddress], f.as(f.black));
        await f.chess.write.resign([id], f.as(f.black));
      }
      const total = STAKE * 2n;
      expect((await gameInfo(f.chess, 0n)).whiteBalance).to.equal(total - (total * 250n) / 10000n);
      expect((await gameInfo(f.chess, 1n)).whiteBalance).to.equal(total - (total * 1300n) / 10000n);
      expect(await f.chess.read.accruedFees()).to.equal((total * 1550n) / 10000n);
    });

    it("a tournament takes its house cut off the prize pot, and only the owner collects it", async () => {
      const f = await loadFixture(deployFixture);
      const t = await hre.viem.deployContract("Tournaments", [f.chess.address]);
      for (const w of [f.white, f.black]) await f.link.write.approve([t.address, usd(1000)], { account: w.account });
      await expect(t.write.setFee([1000], f.as(f.white))).to.be.rejectedWith("NotOwner");
      await expect(t.write.setFee([2001], f.as(f.owner))).to.be.rejectedWith("FeeTooHigh");
      await t.write.setFee([1000], f.as(f.owner)); // 10%
      const fee = usd(10);
      await t.write.create(["Raked", STAKE, 0, 0, fee, 0, 24 * 3600], f.as(f.white));
      await t.write.setFee([0], f.as(f.owner)); // a later change does not touch this tournament
      expect(await t.read.getFee([0n])).to.equal(1000);
      await t.write.join([0n], f.as(f.black));
      await t.write.start([0n], f.as(f.white));
      const id = await f.chess.read.gameCount();
      await f.chess.write.createGame([STAKE, zeroAddress, 0, 0], f.as(f.white));
      await f.chess.write.joinGame([id, zeroAddress], f.as(f.black));
      await f.chess.write.resign([id], f.as(f.black));
      await t.write.settle([0n, [id]], f.as(f.white));
      const pot = fee * 2n;
      expect(await t.read.claimable([addr(f.white)])).to.equal(pot - pot / 10n);
      expect(await t.read.accruedFees()).to.equal(pot / 10n);
      await expect(t.write.withdrawFees(f.as(f.white))).to.be.rejectedWith("NotOwner");
      const before = await f.link.read.balanceOf([addr(f.owner)]);
      await t.write.withdrawFees(f.as(f.owner));
      expect((await f.link.read.balanceOf([addr(f.owner)])) - before).to.equal(pot / 10n);
      await t.write.claimPrizes(f.as(f.white));
      expect(await f.link.read.balanceOf([t.address])).to.equal(0n);
      // Ownership moves in two steps.
      await t.write.transferOwnership([addr(f.stranger)], f.as(f.owner));
      await t.write.acceptOwnership(f.as(f.stranger));
      await expect(t.write.setFee([500], f.as(f.owner))).to.be.rejectedWith("NotOwner");
    });
  });

  describe("ownership", () => {
    it("is handed over in two steps, and the old owner loses every power", async () => {
      const f = await loadFixture(activeGameFixture);
      await expect(f.chess.write.transferOwnership([f.stranger.account.address], f.as(f.white))).to.be.rejectedWith("NotOwner");
      await f.chess.write.transferOwnership([f.stranger.account.address]);
      // Nothing changes until the new owner accepts.
      expect(await f.chess.read.owner()).to.equal(getAddress(f.owner.account.address));
      await expect(f.chess.write.acceptOwnership(f.as(f.white))).to.be.rejectedWith("NotOwner");
      await expect(f.chess.write.arbitrate([0n, 1, false], f.as(f.stranger))).to.be.rejectedWith("NotOwner");
      await f.chess.write.acceptOwnership(f.as(f.stranger));
      expect(await f.chess.read.owner()).to.equal(getAddress(f.stranger.account.address));
      expect(await f.chess.read.pendingOwner()).to.equal(zeroAddress);
      await expect(f.chess.write.arbitrate([0n, 1, false])).to.be.rejectedWith("NotOwner");
      await expect(f.chess.write.setArbiter([f.owner.account.address])).to.be.rejectedWith("NotOwner");
      await expect(f.chess.write.withdrawFees()).to.be.rejectedWith("NotOwner");
      // Fees follow the owner.
      await f.chess.write.arbitrate([0n, 1, false], f.as(f.stranger));
      const before = await f.link.read.balanceOf([f.stranger.account.address]);
      await f.chess.write.withdrawFees(f.as(f.stranger));
      expect((await f.link.read.balanceOf([f.stranger.account.address])) - before).to.equal(usd(0.5));
    });
  });

  describe("referee (Chainlink CRE consumer)", () => {
    const { encodeAbiParameters } = require("viem");
    const report = (gameId, result, forfeit, ply, reason) =>
      encodeAbiParameters(
        [{ type: "uint256" }, { type: "uint8" }, { type: "bool" }, { type: "uint256" }, { type: "uint8" }],
        [gameId, result, forfeit, ply, reason]
      );

    async function refereeFixture() {
      const f = await activeGameFixture();
      // `stranger` plays the Chainlink forwarder.
      const referee = await hre.viem.deployContract("ChessReferee", [f.chess.address, f.stranger.account.address]);
      await f.chess.write.setArbiter([referee.address], f.as(f.owner));
      await referee.write.setReporter([f.stranger.account.address, true], f.as(f.owner));
      return { ...f, referee, forwarder: f.stranger };
    }

    it("behind an open forwarder, only allowed reporters can originate a verdict", async () => {
      const f = await activeGameFixture();
      const open = await hre.viem.deployContract("OpenForwarder");
      const referee = await hre.viem.deployContract("ChessReferee", [f.chess.address, open.address]);
      await f.chess.write.setArbiter([referee.address], f.as(f.owner));
      // Black tries to award itself the game through the forwarder that checks nothing.
      await expect(open.write.relay([referee.address, "0x", report(0n, 2, false, 0n, 2)], f.as(f.black))).to.be.rejectedWith(
        "NotReporter"
      );
      await expect(referee.write.setReporter([f.black.account.address, true], f.as(f.black))).to.be.rejectedWith("NotOwner");
      await referee.write.setReporter([f.stranger.account.address, true], f.as(f.owner));
      await open.write.relay([referee.address, "0x", report(0n, 3, false, 0n, 3)], f.as(f.stranger));
      expect((await gameInfo(f.chess)).result).to.equal(3); // Draw
    });

    it("settles a checkmate from a forwarded report; the loser keeps capture gains", async () => {
      const f = await loadFixture(refereeFixture);
      await playSan(f, "e4 e5 Bc4 Nc6 d4 exd4 Qh5 Nf6 Qxf7#".split(" "));
      await f.referee.write.onReport(["0x", report(0n, 1, false, 9n, 2)], f.as(f.forwarder));
      const g = await gameInfo(f.chess);
      expect(g.status).to.equal(3);
      expect(g.result).to.equal(1); // WhiteWins
      expect(g.blackBalance > 0n).to.equal(true); // black captured a pawn and keeps it
      // The same verdict can't be applied twice.
      await expect(f.referee.write.onReport(["0x", report(0n, 1, false, 9n, 2)], f.as(f.forwarder))).to.be.rejectedWith(
        "WrongStatus"
      );
    });

    it("an illegal move forfeits everything, including illegal capture gains", async () => {
      const f = await loadFixture(refereeFixture);
      await playSan(f, ["e4", "e5"]);
      // White teleports the queen from d1 onto black's queen at d8: accepted by the contract, illegal in chess.
      await f.chess.write.makeMove([0n, encodeMove({ from: "d1", to: "d8" })], f.as(f.white));
      const before = await gameInfo(f.chess);
      expect(before.whiteBalance > STAKE).to.equal(true); // the cheat paid out...
      await f.referee.write.onReport(["0x", report(0n, 2, true, 3n, 1)], f.as(f.forwarder));
      const g = await gameInfo(f.chess);
      expect(g.result).to.equal(2); // BlackWins
      expect(g.whiteBalance).to.equal(0n); // ...and is taken back in full
      const total = STAKE * 2n;
      expect(g.blackBalance).to.equal(total - (total * 25n) / 1000n);
    });

    it("only the forwarder can deliver reports, and only the arbiter or owner can arbitrate", async () => {
      const f = await loadFixture(refereeFixture);
      await expect(f.referee.write.onReport(["0x", report(0n, 1, false, 0n, 2)], f.as(f.white))).to.be.rejectedWith(
        "NotForwarder"
      );
      await expect(f.chess.write.arbitrate([0n, 1, true], f.as(f.forwarder))).to.be.rejectedWith("NotOwner");
      await expect(f.chess.write.setArbiter([f.white.account.address], f.as(f.white))).to.be.rejectedWith("NotOwner");
      await expect(f.referee.write.setForwarder([f.white.account.address], f.as(f.white))).to.be.rejectedWith("NotOwner");
    });

    it("can require a specific workflow owner in the report metadata", async () => {
      const f = await loadFixture(refereeFixture);
      const { concat, pad, zeroHash } = require("viem");
      const workflowOwner = f.owner.account.address;
      await f.referee.write.setExpectedWorkflowOwner([workflowOwner], f.as(f.owner));
      const meta = (who) => concat([zeroHash, pad("0x", { size: 10 }), who, "0x0001"]);
      await expect(
        f.referee.write.onReport([meta(f.white.account.address), report(0n, 3, false, 0n, 3)], f.as(f.forwarder))
      ).to.be.rejectedWith("WrongWorkflowOwner");
      await expect(f.referee.write.onReport(["0x", report(0n, 3, false, 0n, 3)], f.as(f.forwarder))).to.be.rejectedWith(
        "WrongWorkflowOwner"
      );
      await f.referee.write.onReport([meta(workflowOwner), report(0n, 3, false, 0n, 3)], f.as(f.forwarder));
      expect((await gameInfo(f.chess)).result).to.equal(3); // Draw
    });

    it("advertises the IReceiver interface", async () => {
      const f = await loadFixture(refereeFixture);
      expect(await f.referee.read.supportsInterface(["0x01ffc9a7"])).to.equal(true); // ERC165
      expect(await f.referee.read.supportsInterface(["0x805f2132"])).to.equal(true); // onReport(bytes,bytes)
      expect(await f.referee.read.supportsInterface(["0xdeadbeef"])).to.equal(false);
    });
  });

  describe("chess clock", () => {
    async function clockFixture() {
      const f = await deployFixture();
      await f.chess.write.createGame([STAKE, zeroAddress, 300, 5], f.as(f.white)); // 5 minutes + 5 seconds
      await f.chess.write.joinGame([0n, zeroAddress], f.as(f.black));
      return f;
    }
    const clock = async (f) => {
      const [base, increment, whiteTime, blackTime] = await f.chess.read.getClock([0n]);
      return { base, increment, whiteTime, blackTime };
    };

    it("charges the mover for their thinking time and adds the increment, from the third move", async () => {
      const f = await loadFixture(clockFixture);
      expect(await clock(f)).to.deep.equal({ base: 300, increment: 5, whiteTime: 300, blackTime: 300 });
      // Each side's first move is free: the clocks start once both are at the board.
      await time.increase(40);
      await playSan(f, ["e4"]);
      expect(await clock(f)).to.deep.equal({ base: 300, increment: 5, whiteTime: 300, blackTime: 300 });
      await time.increase(60);
      const game = new Chess();
      game.move("e4");
      await f.chess.write.makeMove([0n, encodeMove(game.move("e5"))], f.as(f.black));
      expect(await clock(f)).to.deep.equal({ base: 300, increment: 5, whiteTime: 300, blackTime: 300 });
      await time.increase(40);
      await f.chess.write.makeMove([0n, encodeMove(game.move("Nf3"))], f.as(f.white));
      const afterWhite = await clock(f);
      expect(afterWhite.whiteTime).to.be.within(263, 265); // 300 - ~41 + 5
      expect(afterWhite.blackTime).to.equal(300);
      await time.increase(10);
      await f.chess.write.makeMove([0n, encodeMove(game.move("Nc6"))], f.as(f.black));
      expect((await clock(f)).blackTime).to.be.within(293, 295);
    });

    it("a player whose clock ran out can't move, and the opponent claims the win", async () => {
      const f = await loadFixture(clockFixture);
      await playSan(f, ["e4", "e5", "Nf3"]); // black on the clock with 300s
      await expect(f.chess.write.claimTimeout([0n], f.as(f.white))).to.be.rejectedWith("TimeoutNotReached");
      await time.increase(301);
      await expect(
        f.chess.write.makeMove([0n, encodeMove({ from: "b8", to: "c6" })], f.as(f.black))
      ).to.be.rejectedWith("TimeExpired");
      await f.chess.write.claimTimeout([0n], f.as(f.white));
      expect((await gameInfo(f.chess)).result).to.equal(1); // WhiteWins
    });

    describe("first moves", () => {
      it("no time runs out before both first moves: a win on time can't be claimed", async () => {
        const f = await loadFixture(clockFixture);
        await time.increase(3600);
        await expect(f.chess.write.claimTimeout([0n], f.as(f.black))).to.be.rejectedWith("TimeoutNotReached");
        await playSan(f, ["e4"]);
        await time.increase(3600);
        await expect(f.chess.write.claimTimeout([0n], f.as(f.white))).to.be.rejectedWith("TimeoutNotReached");
      });

      it("a missing first move: after the window either player calls it off and both stakes go back", async () => {
        const f = await loadFixture(clockFixture);
        await expect(f.chess.write.abortGame([0n], f.as(f.black))).to.be.rejectedWith("TimeoutNotReached");
        await time.increase(Number(await f.chess.read.FIRST_MOVE_TIME()));
        await expect(f.chess.write.abortGame([0n], f.as(f.stranger))).to.be.rejectedWith("NotPlayer");
        const white = await f.link.read.balanceOf([f.white.account.address]);
        const black = await f.link.read.balanceOf([f.black.account.address]);
        await f.chess.write.abortGame([0n], f.as(f.black));
        const g = await gameInfo(f.chess);
        expect(g.status).to.equal(4); // Cancelled
        expect(g.whiteBalance + g.blackBalance).to.equal(0n);
        expect(await f.link.read.balanceOf([f.white.account.address])).to.equal(white + STAKE);
        expect(await f.link.read.balanceOf([f.black.account.address])).to.equal(black + STAKE);
        expect(await f.link.read.balanceOf([f.chess.address])).to.equal(0n);
        await expect(f.chess.write.withdraw([0n], f.as(f.white))).to.be.rejectedWith("WrongStatus");
        await expect(f.chess.write.abortGame([0n], f.as(f.white))).to.be.rejectedWith("WrongStatus");
        const [wins, draws, losses] = await f.chess.read.stats([f.white.account.address]);
        expect(wins + draws + losses).to.equal(0); // not a game on anyone's record
      });

      it("Black's first move has its own window, from White's; after both moves there is nothing to abort", async () => {
        const f = await loadFixture(clockFixture);
        await time.increase(100);
        await playSan(f, ["e4"]);
        await expect(f.chess.write.abortGame([0n], f.as(f.white))).to.be.rejectedWith("TimeoutNotReached");
        await time.increase(Number(await f.chess.read.FIRST_MOVE_TIME()));
        await f.chess.write.abortGame([0n], f.as(f.white));
        expect((await gameInfo(f.chess)).status).to.equal(4);

        const g = await loadFixture(clockFixture);
        await playSan(g, ["e4", "e5"]);
        await time.increase(3600);
        await expect(g.chess.write.abortGame([0n], g.as(g.white))).to.be.rejectedWith("WrongStatus");
      });

      it("a game without a clock has no first-move window", async () => {
        const f = await loadFixture(activeGameFixture);
        await time.increase(3600);
        await expect(f.chess.write.abortGame([0n], f.as(f.black))).to.be.rejectedWith("WrongStatus");
      });
    });

    describe("out of time against too little to checkmate with", () => {
      // The contract leaves legality to the referee, so White's queen can sweep the board here and leave
      // Black with exactly `keep`. It ends with White to move and out of time.
      async function swept(keep) {
        const f = await loadFixture(clockFixture);
        const black = ["a8", "b8", "c8", "d8", "f8", "g8", "h8", "a7", "b7", "c7", "d7", "e7", "f7", "g7", "h7"];
        let queen = "d1";
        let king = "e8";
        for (const to of black.filter((s) => !keep.includes(s))) {
          await f.chess.write.makeMove([0n, encodeMove({ from: queen, to })], f.as(f.white));
          queen = to;
          const next = king === "e5" ? "e6" : "e5";
          await f.chess.write.makeMove([0n, encodeMove({ from: king, to: next })], f.as(f.black));
          king = next;
        }
        await time.increase(1000);
        return f;
      }

      for (const [name, keep] of [["a king", []], ["a king and a knight", ["b8"]], ["a king and a bishop", ["c8"]]]) {
        it(`${name}: a draw, free of fees, with captures kept`, async () => {
          const f = await swept(keep);
          const before = await gameInfo(f.chess);
          await expect(f.chess.write.claimTimeout([0n], f.as(f.stranger))).to.be.rejectedWith("NotPlayer");
          await f.chess.write.claimTimeout([0n], f.as(f.black));
          const after = await gameInfo(f.chess);
          expect(after.result).to.equal(3); // Draw
          expect(after.whiteBalance).to.equal(before.whiteBalance);
          expect(after.blackBalance).to.equal(before.blackBalance);
          expect(await f.chess.read.accruedFees()).to.equal(0n);
        });
      }

      for (const [name, keep] of [["a pawn", ["a7"]], ["a rook", ["a8"]], ["a queen", ["d8"]], ["two knights", ["b8", "g8"]], ["a knight and a bishop", ["b8", "c8"]]]) {
        it(`a king and ${name}: still a win`, async () => {
          const f = await swept(keep);
          await expect(f.chess.write.claimTimeout([0n], f.as(f.white))).to.be.rejectedWith("NotPlayer");
          await f.chess.write.claimTimeout([0n], f.as(f.black));
          expect((await gameInfo(f.chess)).result).to.equal(2); // BlackWins
        });
      }

      it("the player out of time can settle the draw too, but not before time is up", async () => {
        const f = await loadFixture(clockFixture);
        await expect(f.chess.write.claimTimeout([0n], f.as(f.white))).to.be.rejectedWith("NotPlayer");
        const g = await swept([]);
        await g.chess.write.claimTimeout([0n], g.as(g.white));
        expect((await gameInfo(g.chess)).result).to.equal(3);
      });

      it("what the player out of time has left makes no difference", async () => {
        const f = await swept(["b8", "g8"]); // Black, with two knights, beats White's full army on time
        await f.chess.write.claimTimeout([0n], f.as(f.black));
        expect((await gameInfo(f.chess)).result).to.equal(2);
      });
    });

    it("rejects clock settings that could overflow or make no sense", async () => {
      const f = await loadFixture(deployFixture);
      const create = (clock, inc) => f.chess.write.createGame([STAKE, zeroAddress, clock, inc], f.as(f.white));
      await expect(create(100, 4294967200)).to.be.rejectedWith("InvalidClock");
      await expect(create(4294967295, 0)).to.be.rejectedWith("InvalidClock");
      await expect(create(0, 5)).to.be.rejectedWith("InvalidClock");
      await create(3 * 3600, 300); // the maximums are allowed
    });

    it("games without a clock keep the per-move timeout", async () => {
      const f = await loadFixture(activeGameFixture);
      expect((await f.chess.read.getClock([0n]))[0]).to.equal(0);
      await time.increase(600);
      await playSan(f, ["e4"]); // well past any 5-minute clock, still fine
    });
  });

  describe("chess.com ratings (Chainlink CRE consumer)", () => {
    const { encodeAbiParameters } = require("viem");
    const report = (player, handle, rapid, blitz, bullet, outcome) =>
      encodeAbiParameters(
        [{ type: "address" }, { type: "string" }, { type: "uint16" }, { type: "uint16" }, { type: "uint16" }, { type: "uint8" }],
        [player, handle, rapid, blitz, bullet, outcome]
      );
    async function ratingsFixture() {
      const f = await deployFixture();
      const open = await hre.viem.deployContract("OpenForwarder");
      const ratings = await hre.viem.deployContract("ChessRatings", [open.address]);
      await ratings.write.setReporter([f.stranger.account.address, true]);
      const deliver = (r, from = f.stranger) => open.write.relay([ratings.address, "0x", r], f.as(from));
      return { ...f, open, ratings, deliver };
    }

    it("links a verified account and shows its ratings; only a reporter can deliver", async () => {
      const f = await loadFixture(ratingsFixture);
      const alice = f.white.account.address;
      await expect(f.ratings.write.requestLink(["Alice"], f.as(f.white))).to.be.rejectedWith("InvalidHandle");
      await expect(f.ratings.write.requestLink(["al"], f.as(f.white))).to.be.rejectedWith("InvalidHandle");
      await f.ratings.write.requestLink(["alice_w"], f.as(f.white));
      expect(await f.ratings.read.pending([alice])).to.equal("alice_w");
      // The player cannot report on themselves through the forwarder that checks nothing.
      await expect(f.deliver(report(alice, "alice_w", 2800, 2800, 2800, 1), f.white)).to.be.rejectedWith("NotReporter");
      await expect(f.ratings.write.onReport(["0x", report(alice, "alice_w", 1, 1, 1, 1)], f.as(f.stranger))).to.be.rejectedWith("NotForwarder");
      await f.deliver(report(alice, "alice_w", 1450, 1380, 0, 1));
      const r = await f.ratings.read.ratingOf([alice]);
      expect([r.handle, r.rapid, r.blitz, r.bullet]).to.deep.equal(["alice_w", 1450, 1380, 0]);
      expect(await f.ratings.read.pending([alice])).to.equal("");
      const [first, second] = await f.ratings.read.getRatings([[alice, f.black.account.address]]);
      expect(first.rapid).to.equal(1450);
      expect(second.handle).to.equal("");
    });

    it("records a failed check, ignores stale reports, and keeps one account to one player", async () => {
      const f = await loadFixture(ratingsFixture);
      const [alice, bob] = [f.white.account.address, f.black.account.address];
      await f.ratings.write.requestLink(["alice_w"], f.as(f.white));
      await f.deliver(report(alice, "alice_w", 0, 0, 0, 2)); // code not on the profile
      expect(await f.ratings.read.lastFailure([alice])).to.equal(2);
      expect((await f.ratings.read.ratingOf([alice])).handle).to.equal("");
      // A report for a request the player has since replaced changes nothing.
      await f.ratings.write.requestLink(["alice_2"], f.as(f.white));
      await f.deliver(report(alice, "alice_w", 1500, 1500, 1500, 1));
      expect((await f.ratings.read.ratingOf([alice])).handle).to.equal("");
      await f.deliver(report(alice, "alice_2", 1500, 1400, 1300, 1));
      expect((await f.ratings.read.ratingOf([alice])).handle).to.equal("alice_2");

      // Bob cannot take the account Alice holds, even with a "verified" report.
      await f.ratings.write.requestLink(["alice_2"], f.as(f.black));
      await f.deliver(report(bob, "alice_2", 1500, 1400, 1300, 1));
      expect(await f.ratings.read.lastFailure([bob])).to.equal(4);
      expect((await f.ratings.read.ratingOf([bob])).handle).to.equal("");
      // Alice refreshes hers, then unlinks: the account is free again.
      await f.ratings.write.requestLink(["alice_2"], f.as(f.white));
      await f.deliver(report(alice, "alice_2", 1600, 1400, 1300, 1));
      expect((await f.ratings.read.ratingOf([alice])).rapid).to.equal(1600);
      await f.ratings.write.unlink(f.as(f.white));
      expect((await f.ratings.read.ratingOf([alice])).handle).to.equal("");
      await f.ratings.write.requestLink(["alice_2"], f.as(f.black));
      await f.deliver(report(bob, "alice_2", 1500, 1400, 1300, 1));
      expect((await f.ratings.read.ratingOf([bob])).handle).to.equal("alice_2");
    });

    it("accepts Chainlink's raw report format through the forwarder", async () => {
      const f = await loadFixture(ratingsFixture);
      const { concat, pad, toHex } = require("viem");
      const alice = f.white.account.address;
      await f.ratings.write.requestLink(["alice_w"], f.as(f.white));
      const header = concat([toHex(1, { size: 1 }), pad("0x01", { size: 32 }), toHex(0, { size: 4 }), toHex(0, { size: 4 }), toHex(0, { size: 4 }), pad("0x", { size: 32 }), pad(toHex("rating"), { size: 10, dir: "right" }), f.stranger.account.address, "0x0001"]);
      await f.open.write.report([f.ratings.address, concat([header, report(alice, "alice_w", 1234, 0, 0, 1)]), "0x", []], f.as(f.stranger));
      expect((await f.ratings.read.ratingOf([alice])).rapid).to.equal(1234);
    });
  });

  describe("player names", () => {
    it("claims unique lowercase names, each for good", async () => {
      const [, alice, bob] = await hre.viem.getWalletClients();
      const names = await hre.viem.deployContract("PlayerNames");
      const as = (w) => ({ account: w.account });
      await names.write.setName(["magnus_99"], as(alice));
      expect(await names.read.nameOf([alice.account.address])).to.equal("magnus_99");
      await expect(names.write.setName(["magnus_99"], as(bob))).to.be.rejectedWith("NameTaken");
      for (const bad of ["ab", "Magnus", "has space", "waytoolongforausername", "emoji🙂"]) {
        await expect(names.write.setName([bad], as(bob))).to.be.rejectedWith("InvalidName");
      }
      // A name can't be changed, not even to itself, and the old one is never freed for someone else.
      await expect(names.write.setName(["hikaru"], as(alice))).to.be.rejectedWith("NameAlreadySet");
      await expect(names.write.setName(["magnus_99"], as(alice))).to.be.rejectedWith("NameAlreadySet");
      await names.write.setName(["hikaru"], as(bob));
      expect(await names.read.ownerOfName([keccak256(toHex("magnus_99"))])).to.equal(getAddress(alice.account.address));
      expect(await names.read.namesOf([[alice.account.address, bob.account.address, names.address]])).to.deep.equal([
        "magnus_99",
        "hikaru",
        "",
      ]);
    });
  });
});
