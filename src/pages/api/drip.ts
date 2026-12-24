import type { NextApiRequest, NextApiResponse } from "next";
import { createPublicClient, createWalletClient, http, isAddress, parseEther, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CHAIN, CONTRACT_ADDRESS, IS_LOCAL, IS_MAINNET, TOKEN_ADDRESS, TOKEN_DECIMALS } from "../../config";
import { degenChessAbi, erc20Abi } from "../../contracts/abi";
import { alertIfLow } from "../../lib/alerts";

// Testnet faucet: tops a player up with gas (MON) and test dollars, and tops up a game key that runs low
// in the middle of a game, so nobody is stopped mid-game for a passkey. It never holds user keys or
// funds - it only sends from its own balance, and only to addresses that are running low.
const MON_FLOOR = parseEther("1");
const MON_DRIP = parseEther("1");
const USD_FLOOR = parseUnits("10", TOKEN_DECIMALS);
const USD_DRIP = parseUnits("100", TOKEN_DECIMALS);
const COOLDOWN_MS = 60_000;
// A game key: topped up only while its game is being played, and only a few times a game.
const KEY_FLOOR = parseEther("0.1");
const KEY_DRIP = parseEther("0.4");
const KEY_DRIPS_PER_GAME = 4;
const keyDrips = new Map<string, number>();
const ACTIVE = 2;

// First account of `npx hardhat node` (public, local chain only).
const HARDHAT_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const lastDrip = new Map<string, number>();
// The faucet account sends one request at a time so concurrent sign-ups can't collide on nonces.
let queue: Promise<unknown> = Promise.resolve();

// Block of the faucet's most recent transaction (per server instance), for the reserve-balance gap.
let lastTxBlock = 0n;
const QUIET_BLOCKS = 4n;

/** Waits until the faucet has been quiet for a few blocks (bounded, so local chains don't hang). */
async function quietGap(publicClient: { getBlockNumber: () => Promise<bigint> }) {
  const deadline = Date.now() + 3000;
  while (lastTxBlock > 0n && Date.now() < deadline) {
    if ((await publicClient.getBlockNumber()) >= lastTxBlock + QUIET_BLOCKS) return;
    await new Promise((r) => setTimeout(r, 250));
  }
}

function faucetAccount() {
  const key = process.env.FAUCET_PRIVATE_KEY ?? (IS_LOCAL ? HARDHAT_KEY : process.env.DEPLOYER_PRIVATE_KEY);
  if (!key) return null;
  return privateKeyToAccount((key.startsWith("0x") ? key : `0x${key}`) as `0x${string}`);
}

type Body = { funded: boolean; blockNumber?: string } | { error: string };

/** Sends MON from the faucet, one transaction at a time, after the reserve-balance gap. Returns its block. */
async function sendMon(account: ReturnType<typeof privateKeyToAccount>, to: `0x${string}`, value: bigint) {
  const publicClient = createPublicClient({ chain: CHAIN, transport: http() });
  const wallet = createWalletClient({ account, chain: CHAIN, transport: http() });
  for (let attempt = 0; ; attempt++) {
    await quietGap(publicClient);
    const hash = await wallet.sendTransaction({ to, value });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    lastTxBlock = receipt.blockNumber;
    if (receipt.status === "success") return receipt.blockNumber;
    if (attempt >= 2) throw new Error("MON transfer reverted (faucet balance or reserve rule)");
  }
}

/** Mid-game: the key that makes this player's moves is nearly out of gas. Checked on-chain before anything is sent. */
async function topUpGameKey(req: NextApiRequest, res: NextApiResponse<Body>, account: ReturnType<typeof privateKeyToAccount>) {
  const { gameKey, gameId } = req.body ?? {};
  if (typeof gameKey !== "string" || !isAddress(gameKey) || typeof gameId !== "string" || !/^\d{1,12}$/.test(gameId)) return res.status(400).json({ error: "bad game key" });
  const key = gameKey.toLowerCase();
  const perGame = `${gameId}:${key}`;
  if (Date.now() - (lastDrip.get(key) ?? 0) < COOLDOWN_MS) return res.status(429).json({ error: "try again in a minute" });
  if ((keyDrips.get(perGame) ?? 0) >= KEY_DRIPS_PER_GAME) return res.status(429).json({ error: "this game has had its top-ups" });
  const publicClient = createPublicClient({ chain: CHAIN, transport: http() });
  const [game, keys, balance] = await Promise.all([
    publicClient.readContract({ address: CONTRACT_ADDRESS, abi: degenChessAbi, functionName: "getGame", args: [BigInt(gameId)] }),
    publicClient.readContract({ address: CONTRACT_ADDRESS, abi: degenChessAbi, functionName: "getGameKeys", args: [BigInt(gameId)] }),
    publicClient.getBalance({ address: gameKey }),
  ]);
  if (Number(game[5]) !== ACTIVE || !keys.some((k) => k.toLowerCase() === key)) return res.status(403).json({ error: "not a key of a game being played" });
  if (balance >= KEY_FLOOR) return res.status(200).json({ funded: false });
  lastDrip.set(key, Date.now());
  keyDrips.set(perGame, (keyDrips.get(perGame) ?? 0) + 1);
  const result = queue.then(() => sendMon(account, gameKey, KEY_DRIP));
  queue = result.catch(() => undefined);
  try {
    const blockNumber = await result;
    await alertIfLow();
    return res.status(200).json({ funded: true, blockNumber: blockNumber.toString() });
  } catch (e) {
    lastDrip.delete(key);
    console.error("game key top-up failed", e);
    return res.status(500).json({ error: "faucet transaction failed" });
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse<Body>) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  // Real money: nothing is given away on mainnet (free money gets farmed by fake accounts).
  if (IS_MAINNET) return res.status(404).json({ error: "no faucet on mainnet" });
  const account = faucetAccount();
  if (!account) return res.status(503).json({ error: "faucet not configured" });
  if (req.body?.gameKey !== undefined) return topUpGameKey(req, res, account);
  const address = req.body?.address;
  if (typeof address !== "string" || !isAddress(address)) return res.status(400).json({ error: "bad address" });

  const key = address.toLowerCase();
  if (Date.now() - (lastDrip.get(key) ?? 0) < COOLDOWN_MS) return res.status(429).json({ error: "try again in a minute" });
  lastDrip.set(key, Date.now());

  const run = async (): Promise<Body> => {
    const publicClient = createPublicClient({ chain: CHAIN, transport: http() });
    const wallet = createWalletClient({ account, chain: CHAIN, transport: http() });
    const [mon, usd] = await Promise.all([
      publicClient.getBalance({ address }),
      publicClient.readContract({ address: TOKEN_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
    ]);

    // Monad's reserve-balance rule: an account under 10 MON can only send MON in a transaction if it
    // has sent nothing else in the previous 3 blocks. So the MON transfer goes first, after a quiet
    // gap, and its receipt is checked; the mint (no value) follows.
    let blockNumber: bigint | undefined;
    if (mon < MON_FLOOR) blockNumber = await sendMon(account, address, MON_DRIP);
    if (usd < USD_FLOOR) {
      const hash = await wallet.writeContract({
        address: TOKEN_ADDRESS,
        abi: erc20Abi,
        functionName: "mint",
        args: [address, USD_DRIP],
      });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      lastTxBlock = receipt.blockNumber;
      if (receipt.status !== "success") throw new Error("mint reverted");
      blockNumber ??= receipt.blockNumber;
    }
    return { funded: blockNumber !== undefined, blockNumber: blockNumber?.toString() };
  };

  const result = queue.then(run, run);
  queue = result.catch(() => undefined);
  try {
    const outcome = await result;
    await alertIfLow(); // every sign-up is a chance to notice the faucet running down
    res.status(200).json(outcome);
  } catch (e) {
    await alertIfLow();
    lastDrip.delete(key);
    console.error("drip failed", e);
    res.status(500).json({ error: "faucet transaction failed" });
  }
}
