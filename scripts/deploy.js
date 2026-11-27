// Deploys DegenChess, and on Monad the ChessReferee that lets the Chainlink CRE workflow settle games.
// Unless PAYMENT_TOKEN is set, it also deploys MockUSD (tUSD, 6 decimals) as the stake token.
//   npx hardhat run scripts/deploy.js --network localhost
//   PAYMENT_TOKEN=0x... npx hardhat run scripts/deploy.js --network monadTestnet   (key from .env.local)
const hre = require("hardhat");
const { parseUnits } = require("viem");

// Chainlink forwarders on Monad testnet (docs.chain.link/cre/supported-networks).
// The mock forwarder delivers reports from `cre workflow simulate --broadcast`; switch to the
// production KeystoneForwarder with ChessReferee.setForwarder once the workflow is deployed to a DON.
const MONAD_TESTNET_MOCK_FORWARDER = "0xB9F79d863261869B234c481D1f9A7af84AeAd192";

// Mainnet: careful launch defaults (see docs/MAINNET.md). Stakes in USDC (6 decimals).
const MAINNET_TIER_POLICY = "10:86400,50:21600,250:3600,unlimited:0";
const MAINNET_MAX_TOTAL_HELD = "5000";

async function main() {
  const local = hre.network.name === "localhost" || hre.network.name === "hardhat";
  const mainnet = hre.network.name === "monad";
  if (mainnet) {
    // Real money: refuse to guess. Every one of these must be given explicitly.
    for (const v of ["PAYMENT_TOKEN", "RISK_OPERATOR", "OWNER_MULTISIG"]) {
      if (!process.env[v]) throw new Error(`${v} is required for a mainnet deploy (see docs/MAINNET.md)`);
    }
    // The referee: a Chainlink forwarder (ChessReferee behind a DON), or our own key as the arbiter
    // (tools/referee-watch.mjs with REFEREE_MODE=arbiter), which costs nothing but gas.
    if (!process.env.FORWARDER_ADDRESS && !process.env.REFEREE_ARBITER) {
      throw new Error("set FORWARDER_ADDRESS (Chainlink) or REFEREE_ARBITER (the referee server's address) for a mainnet deploy");
    }
  }
  const moveTimeout = BigInt(process.env.MOVE_TIMEOUT_SECONDS || (local ? 300 : 24 * 60 * 60));

  let token = process.env.PAYMENT_TOKEN;
  if (!token) {
    const usd = await hre.viem.deployContract("MockUSD");
    token = usd.address;
    if (local) {
      for (const w of await hre.viem.getWalletClients()) {
        await usd.write.mint([w.account.address, parseUnits("1000", 6)]);
      }
    }
  }

  const chess = await hre.viem.deployContract("DegenChess", [token, moveTimeout]);
  console.log(`DegenChess deployed to ${chess.address} (token ${token}, move timeout ${moveTimeout}s)`);

  // Fair-play limits per trust tier, as "maxStake:holdSeconds" for tiers 0..3 ("unlimited" for no cap).
  // Monad testnet defaults keep the holds short so testers are not kept waiting; see docs/MAINNET.md
  // for the mainnet values. Locally nothing is limited unless TIER_POLICY is set.
  const policy = process.env.TIER_POLICY ?? (local ? "" : mainnet ? MAINNET_TIER_POLICY : "25:600,100:0,500:0,unlimited:0");
  if (policy) {
    const pc = await hre.viem.getPublicClient();
    const tiers = policy.split(",");
    for (let tier = 0; tier < tiers.length; tier++) {
      const [cap, hold] = tiers[tier].split(":");
      const maxStake = cap === "unlimited" ? 2n ** 256n - 1n : parseUnits(cap, 6);
      await pc.waitForTransactionReceipt({ hash: await chess.write.setTierPolicy([tier, maxStake, Number(hold)]) });
    }
    console.log(`Tier policy set: ${policy}`);
  }
  // A cap on everything the contract holds, for a careful launch (in whole tokens; "unlimited" for none).
  const maxHeld = process.env.MAX_TOTAL_HELD ?? (mainnet ? MAINNET_MAX_TOTAL_HELD : "");
  if (maxHeld && maxHeld !== "unlimited") {
    const pc = await hre.viem.getPublicClient();
    await pc.waitForTransactionReceipt({ hash: await chess.write.setMaxTotalHeld([parseUnits(maxHeld, 6)]) });
    console.log(`Contract-wide cap: ${maxHeld}`);
  }
  // The risk service's key (tools/risk/risk-watch.mjs): sets tiers and freezes accounts, nothing else.
  if (process.env.RISK_OPERATOR) {
    const pc = await hre.viem.getPublicClient();
    await pc.waitForTransactionReceipt({ hash: await chess.write.setRiskOperator([process.env.RISK_OPERATOR]) });
    console.log(`Risk operator: ${process.env.RISK_OPERATOR}`);
  }

  const forwarder = process.env.FORWARDER_ADDRESS || (hre.network.name === "monadTestnet" ? MONAD_TESTNET_MOCK_FORWARDER : null);
  let referee = null;
  if (forwarder) {
    const publicClient = await hre.viem.getPublicClient();
    referee = await hre.viem.deployContract("ChessReferee", [chess.address, forwarder]);
    const hash = await chess.write.setArbiter([referee.address]);
    await publicClient.waitForTransactionReceipt({ hash });
    // While reports come through the mock forwarder (which checks nothing), only these accounts may
    // originate one: the deployer and REFEREE_REPORTERS (comma-separated), e.g. the referee server's key.
    const [deployer] = await hre.viem.getWalletClients();
    for (const r of [deployer.account.address, ...(process.env.REFEREE_REPORTERS || "").split(",").filter(Boolean)]) {
      await publicClient.waitForTransactionReceipt({ hash: await referee.write.setReporter([r, true]) });
    }
    console.log(`ChessReferee deployed to ${referee.address} (forwarder ${forwarder}) and set as arbiter`);
  } else if (process.env.REFEREE_ARBITER) {
    // No Chainlink: the referee server's key settles games itself.
    const pc = await hre.viem.getPublicClient();
    await pc.waitForTransactionReceipt({ hash: await chess.write.setArbiter([process.env.REFEREE_ARBITER]) });
    console.log(`Arbiter: ${process.env.REFEREE_ARBITER} (referee server, REFEREE_MODE=arbiter)`);
  }

  // Usernames outlive game redeployments: reuse NAMES_ADDRESS when there is one.
  const names = process.env.NAMES_ADDRESS || (await hre.viem.deployContract("PlayerNames")).address;
  console.log(`PlayerNames at ${names}`);
  // Tournaments only reads this game contract's game count, so it is redeployed with it.
  const tournaments = await hre.viem.deployContract("Tournaments", [chess.address]);
  console.log(`Tournaments deployed to ${tournaments.address}`);

  // Fees, in basis points: on won games, and the house cut of tournament prize pots. Each game and
  // tournament keeps the fee it was created with; the owner can change both later (cap 20%).
  // Locally the contract defaults stay (2.5% and none) so the test plan's amounts hold.
  const gameFee = process.env.GAME_FEE_BPS ?? (local ? "" : "500");
  const tournamentFee = process.env.TOURNAMENT_FEE_BPS ?? (local ? "" : "1000");
  {
    const pc = await hre.viem.getPublicClient();
    if (gameFee) await pc.waitForTransactionReceipt({ hash: await chess.write.setFee([Number(gameFee)]) });
    if (tournamentFee) await pc.waitForTransactionReceipt({ hash: await tournaments.write.setFee([Number(tournamentFee)]) });
    if (gameFee || tournamentFee) console.log(`Fees: games ${gameFee || "default"} bps, tournament pots ${tournamentFee || "default"} bps`);
  }

  // The chess.com ratings register is independent of the game: deployed here only for local runs.
  let ratings = null;
  let ratingsForwarder = null;
  if (local) {
    ratingsForwarder = await hre.viem.deployContract("OpenForwarder");
    ratings = await hre.viem.deployContract("ChessRatings", [ratingsForwarder.address]);
    const [deployer] = await hre.viem.getWalletClients();
    await ratings.write.setReporter([deployer.account.address, true]);
  }

  // Mainnet: hand both contracts with owner powers to the multisig. Nothing changes until the multisig
  // calls acceptOwnership on each, so a mistyped address cannot lock them.
  if (mainnet) {
    const pc = await hre.viem.getPublicClient();
    const to = process.env.OWNER_MULTISIG;
    await pc.waitForTransactionReceipt({ hash: await chess.write.transferOwnership([to]) });
    if (referee) await pc.waitForTransactionReceipt({ hash: await referee.write.transferOwnership([to]) });
    await pc.waitForTransactionReceipt({ hash: await tournaments.write.transferOwnership([to]) });
    console.log(`Ownership offered to ${to}: the multisig must call acceptOwnership() on DegenChess, Tournaments${referee ? " and ChessReferee" : ""}`);
  }

  console.log("\nFor localhost, put this in .env.local. For Monad testnet, update src/deployments.ts and cre/referee/config.staging.json:");
  console.log(`NEXT_PUBLIC_CHAIN=${local ? "localhost" : hre.network.name}`);
  console.log(`NEXT_PUBLIC_CONTRACT_ADDRESS=${chess.address}`);
  console.log(`NEXT_PUBLIC_TOKEN_ADDRESS=${token}`);
  console.log(`NEXT_PUBLIC_NAMES_ADDRESS=${names}`);
  console.log(`NEXT_PUBLIC_TOURNAMENTS_ADDRESS=${tournaments.address}`);
  if (referee) console.log(`REFEREE_ADDRESS=${referee.address}`);
  if (ratings) {
    console.log(`NEXT_PUBLIC_RATINGS_ADDRESS=${ratings.address}`);
    console.log(`RATINGS_FORWARDER=${ratingsForwarder.address}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
