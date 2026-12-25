import { saveDevice, subscribeDevice } from "./pushDevice";
import { TOPICS } from "./pushShared";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  http,
  maxUint256,
  parseEther,
  type Abi,
  type LocalAccount,
  type TransactionReceipt,
} from "viem";
import { toast } from "react-toastify";
import { CHAIN, CONTRACT_ADDRESS, NAMES_ADDRESS, TOKEN_ADDRESS } from "../config";
import { degenChessAbi, erc20Abi, playerNamesAbi } from "../contracts/abi";
import { referrerAddress } from "./referral";
import { startWelcome } from "./welcome";
import {
  createAccount,
  forgetCredentialHint,
  hasCredentialHint,
  passkeyErrorMessage,
  unlockAccount,
  type KeySession,
} from "./mera";

export interface Call {
  address: `0x${string}`;
  abi: Abi | readonly unknown[];
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
  /** Sent instead if the contract refuses this one (a seat someone else took first). */
  orElse?: Call;
}

interface Identity {
  address: `0x${string}`;
  gameKey: `0x${string}`;
}

/** "moves": no message unless it fails, so a blitz game isn't buried in them. "all": no message either way. */
type Quiet = "moves" | "all";

type AfterMoney = (receipt: TransactionReceipt, sign: (message: string) => Promise<`0x${string}`>) => Promise<void>;

interface AccountContext {
  /** The player's money address (their identity in games). Null until first unlock on this device. */
  address: `0x${string}` | null;
  /** The game key address, known once unlocked. */
  gameKey: `0x${string}` | null;
  /** True while the game key is live in memory: moves are prompt-free. */
  unlocked: boolean;
  /** A passkey has been used here before (non-secret hint). */
  returning: boolean;
  /** Label of the action in flight, if any. */
  busy: string | null;
  /** Set after sign-up: how long it took to reach the first confirmed transaction. */
  onboarding: { seconds: number } | null;
  /** Creates the passkey account and claims `name` as its username, in the same ceremony. */
  signUp: (name: string) => Promise<void>;
  unlock: () => Promise<boolean>;
  lock: () => void;
  signOut: () => void;
  /** Prompt-free: signed by the in-memory game key. */
  sendGame: (label: string, call: Call, quiet?: Quiet) => Promise<TransactionReceipt | null>;
  /**
   * Re-prompts for the passkey, then signs the calls in order with the money key. `then` can sign a plain
   * message about the result under the same prompt; its failure never undoes what is already on-chain.
   */
  sendMoney: (label: string, calls: (id: Identity) => Call[] | Promise<Call[]>, then?: AfterMoney) => Promise<TransactionReceipt | null>;
  /** Asks for the passkey and signs a plain message with the money key (no transaction, no toast). */
  signNote: (message: (address: `0x${string}`) => string) => Promise<{ address: `0x${string}`; signature: `0x${string}` }>;
  /** MON to attach to createGame/joinGame so the game key can pay for a full game of moves. */
  gameKeyTopUp: (gameKey: `0x${string}`) => Promise<bigint>;
}

const Ctx = createContext<AccountContext | null>(null);

export const publicClient = createPublicClient({ chain: CHAIN, transport: http() });

const ADDRESS_HINT = "degenchess.address";
const SESSION_IDLE_MS = 30 * 60 * 1000;
const GAME_KEY_GAS_TARGET = parseEther("0.7"); // ~90 moves on Monad testnet: a long 10 + 5 game is about 45 each
const LOW_GAS = parseEther("1"); // below this, ask the faucet before a money action (it can fill a game key)
const SETTLE_BLOCKS = 3n; // Monad checks gas affordability against the balance from 3 blocks back

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What each contract refusal means to a player. */
const CONTRACT_ERRORS: Record<string, string> = {
  StakeAboveLimit: "that stake is above your account's limit. Limits rise as you play fair games",
  AccountFrozen: "your account is paused while a game is reviewed. It reopens automatically",
  PayoutHeld: "these winnings are still in the fair-play check. Try again when the timer ends",
  AboveSelfLimit: "that stake is above the limit you set for yourself. You can change it in your wallet",
  SelfExcludedUntil: "you have paused staking for yourself until the date you chose",
  ContractFull: "Away Chess is at its launch limit for money in play. Try a smaller stake or try again later",
  StakeNotAllowed: "your account can't pay that entry fee right now (a limit, a pause, or a review)",
  PrizeHeld: "your prizes are still in the fair-play check. Try again when the timer ends",
  NothingToClaim: "nothing to claim",
  InsufficientBalance: "not enough funds",
  NothingToWithdraw: "nothing to withdraw",
  NotYourTurn: "it is not your turn",
  TimeExpired: "your clock has run out",
  WrongStatus: "this game has moved on. Refresh and try again",
  NameTaken: "someone already has that username",
  NameAlreadySet: "your username is already set, and it can't be changed",
};

export function shortError(e: unknown): string {
  if (e instanceof BaseError) {
    const reverted = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    const name = reverted?.data?.errorName;
    if (name && CONTRACT_ERRORS[name]) return CONTRACT_ERRORS[name];
    // Monad reports balance problems as a generic "invalid parameters" RPC error; the detail says why. viem
    // has its own words for the same thing when it checks the balance first.
    if (lowGas(e)) return "not enough MON for gas yet - try again in a moment";
    return e.shortMessage.split("\n")[0];
  }
  return e instanceof Error ? e.message : String(e);
}

// MON that has only just arrived (a top-up) is not spendable for a few blocks, so these are worth retrying.
const LOW_GAS_TEXT = /insufficient balance|reserve balance|insufficient funds|exceeds the balance of the account/i;
const lowGas = (e: BaseError) => LOW_GAS_TEXT.test(`${e.details ?? ""} ${e.shortMessage}`);
const isLaggedBalance = (e: unknown) => e instanceof BaseError && lowGas(e);

/** The contract said no, so nothing happened: as opposed to not knowing what happened. */
const refused = (e: unknown) =>
  (e instanceof BaseError && e.walk((x) => x instanceof ContractFunctionRevertedError) !== null) || (e instanceof Error && e.message === "transaction reverted");

/** Wait until `block` is 3 blocks deep (bounded, for chains that don't keep producing blocks). */
async function settle(block: bigint) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if ((await publicClient.getBlockNumber()) >= block + SETTLE_BLOCKS) return;
    await sleep(250);
  }
}

// Monad's reserve-balance rule: an account under 10 MON may only send MON along with a transaction
// if it has sent nothing else in the previous 3 blocks. Track each sender's last transaction so
// value-carrying calls (the ones that forward gas to the game key) wait out that gap.
const lastTxBlock = new Map<string, bigint>();

async function write(account: LocalAccount, call: Call): Promise<TransactionReceipt> {
  const wallet = createWalletClient({ account, chain: CHAIN, transport: http() });
  const previous = lastTxBlock.get(account.address);
  if ((call.value ?? 0n) > 0n && previous !== undefined) await settle(previous + 1n);
  for (let attempt = 0; ; attempt++) {
    try {
      const request = call as any;
      const estimate = await publicClient.estimateContractGas({ ...request, account: account.address });
      // Monad bills the gas limit, so keep the safety margin small.
      const hash = await wallet.writeContract({ ...request, gas: (estimate * 115n) / 100n });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      lastTxBlock.set(account.address, receipt.blockNumber);
      if (receipt.status !== "success") throw new Error("transaction reverted");
      return receipt;
    } catch (e) {
      if (attempt < 5 && isLaggedBalance(e)) {
        await sleep(1200);
        continue;
      }
      throw e;
    }
  }
}

async function drip(address: string): Promise<bigint | null> {
  const res = await fetch("/api/drip", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address }),
  });
  if (!res.ok) return null;
  const body = await res.json();
  return body.blockNumber ? BigInt(body.blockNumber) : null;
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [address, setAddress] = useState<`0x${string}` | null>(null);
  const [gameKey, setGameKey] = useState<`0x${string}` | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [returning, setReturning] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [onboarding, setOnboarding] = useState<{ seconds: number } | null>(null);
  const game = useRef<KeySession | null>(null);
  const lastActivity = useRef(Date.now());

  // Restore the (non-secret) identity hint after mount so server and client render the same HTML.
  useEffect(() => {
    setReturning(hasCredentialHint());
    try {
      const hint = localStorage.getItem(ADDRESS_HINT);
      if (hint) setAddress(hint as `0x${string}`);
    } catch {}
  }, []);

  const adopt = useCallback((sessions: { money: KeySession; game: KeySession }) => {
    game.current?.end();
    game.current = sessions.game;
    lastActivity.current = Date.now();
    setAddress(sessions.money.address);
    setGameKey(sessions.game.address);
    setUnlocked(true);
    setReturning(true);
    try {
      localStorage.setItem(ADDRESS_HINT, sessions.money.address);
    } catch {}
  }, []);

  const lock = useCallback(() => {
    game.current?.end();
    game.current = null;
    setUnlocked(false);
  }, []);

  // Session expiry: the game key is wiped after a stretch of inactivity (and always when the tab closes).
  useEffect(() => {
    const timer = setInterval(() => {
      if (game.current && Date.now() - lastActivity.current > SESSION_IDLE_MS) {
        lock();
        toast.info("Session expired after 30 minutes idle. Unlock with your passkey to keep playing.");
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, [lock]);
  useEffect(() => () => game.current?.end(), []);

  /** Runs `job`, reporting progress through one toast. A quiet job leaves refreshing to the caller. */
  const track = useCallback(
    async <T,>(label: string, job: () => Promise<T>, quiet?: Quiet): Promise<T | null> => {
      setBusy(label);
      const id = quiet ? "" : toast.loading(`${label}...`);
      try {
        const result = await job();
        if (quiet) return result;
        toast.update(id, { render: `${label}: done`, type: "success", isLoading: false, autoClose: 3000 });
        await queryClient.invalidateQueries();
        return result;
      } catch (e) {
        const message = e instanceof BaseError ? shortError(e) : passkeyErrorMessage(e);
        if (quiet === "moves") toast.error(`${label} failed: ${message}`, { autoClose: 8000 });
        if (quiet) return null;
        toast.update(id, { render: `${label} failed: ${message}`, type: "error", isLoading: false, autoClose: 8000 });
        return null;
      } finally {
        setBusy(null);
      }
    },
    [queryClient]
  );

  const signUp = useCallback(async (name: string) => {
    const started = Date.now();
    await track("Creating your account", async () => {
      const sessions = await createAccount();
      adopt(sessions);
      startWelcome();
      // Notifications are on by default: the browser asks now, while the rest of the account is set up.
      const device = subscribeDevice();
      try {
        const fundedAt = await drip(sessions.money.address);
        if (fundedAt !== null) await settle(fundedAt);
        // The player's first transaction: a one-time approval so later stakes are a single transaction.
        // On mainnet a new account has no MON for gas yet; the approval then goes with the first stake.
        const gas = await publicClient.getBalance({ address: sessions.money.address });
        if (gas > 0n) {
          await write(sessions.money.account, {
            address: TOKEN_ADDRESS,
            abi: erc20Abi,
            functionName: "approve",
            args: [CONTRACT_ADDRESS, maxUint256],
          });
        }
        setOnboarding({ seconds: (Date.now() - started) / 1000 });
        if (name && NAMES_ADDRESS && gas > 0n) {
          // A name taken in the meantime shouldn't fail the whole sign-up: the app asks for another before they play.
          await write(sessions.money.account, {
            address: NAMES_ADDRESS,
            abi: playerNamesAbi,
            functionName: "setName",
            args: [name],
          }).catch((e) => toast.warn(refused(e) ? `Someone just took "${name}". Choose another username.` : `Couldn't claim "${name}" just now. Please try again.`));
        }
        // Arrived through someone's invite: record it, so they earn part of the fee on this player's games.
        const referrer = await referrerAddress(publicClient as never).catch(() => null);
        if (referrer && referrer.toLowerCase() !== sessions.money.address.toLowerCase()) {
          await write(sessions.money.account, {
            address: CONTRACT_ADDRESS,
            abi: degenChessAbi,
            functionName: "setReferrer",
            args: [referrer],
          }).catch(() => undefined); // best effort: an invite must never block a sign-up
        }
        // Signed with the money key still open, so turning them on costs no extra passkey prompt. A browser
        // question left unanswered doesn't hold up the account: the steps after sign-up offer a button.
        const sub = await Promise.race([device, sleep(15_000).then(() => null)]);
        if (sub) await saveDevice(sub, sessions.money.address, (message) => sessions.money.account.signMessage({ message }), [...TOPICS]).catch(() => undefined);
      } finally {
        sessions.money.end();
      }
    });
  }, [adopt, track]);

  const unlock = useCallback(async () => {
    const ok = await track("Unlocking", async () => {
      const sessions = await unlockAccount();
      sessions.money.end();
      adopt(sessions);
      void drip(sessions.money.address); // top up in the background if running low
      return true;
    });
    return ok === true;
  }, [adopt, track]);

  const signOut = useCallback(() => {
    lock();
    setAddress(null);
    setGameKey(null);
    setReturning(false);
    setOnboarding(null);
    forgetCredentialHint();
    try {
      localStorage.removeItem(ADDRESS_HINT);
    } catch {}
  }, [lock]);

  const sendGame = useCallback(
    (label: string, call: Call, quiet?: Quiet) =>
      track(
        label,
        async () => {
          const session = game.current;
          if (!session) throw new Error("Unlock with your passkey first.");
          lastActivity.current = Date.now();
          return write(session.account, call);
        },
        quiet
      ),
    [track]
  );

  const sendMoney = useCallback(
    (label: string, calls: (id: Identity) => Call[] | Promise<Call[]>, then?: AfterMoney) =>
      track(label, async () => {
        // Every money action is confirmed with a fresh passkey ceremony; the money key never outlives it.
        const sessions = await unlockAccount();
        try {
          if (address && sessions.money.address !== address) {
            sessions.game.end();
            throw new Error("That passkey belongs to a different account.");
          }
          adopt(sessions);
          if ((await publicClient.getBalance({ address: sessions.money.address })) < LOW_GAS) {
            const fundedAt = await drip(sessions.money.address);
            if (fundedAt !== null) await settle(fundedAt);
          }
          let receipt: TransactionReceipt | null = null;
          let fundedGameKey = false;
          for (const call of await calls({ address: sessions.money.address, gameKey: sessions.game.address })) {
            receipt = await write(sessions.money.account, call).catch((e) => {
              // Only a refusal: if the connection dropped, the first call may still have gone through.
              if (call.orElse && refused(e)) return write(sessions.money.account, call.orElse);
              throw e;
            });
            fundedGameKey ||= (call.value ?? 0n) > 0n;
          }
          if (receipt && then) {
            await then(receipt, (message) => sessions.money.account.signMessage({ message })).catch((e) => toast.warn(e instanceof Error ? e.message : String(e)));
          }
          if (receipt && fundedGameKey) await settle(receipt.blockNumber);
          return receipt as TransactionReceipt;
        } finally {
          sessions.money.end();
        }
      }),
    [address, adopt, track]
  );

  const signNote = useCallback(
    async (message: (address: `0x${string}`) => string) => {
      let sessions: Awaited<ReturnType<typeof unlockAccount>>;
      try {
        sessions = await unlockAccount();
      } catch (e) {
        throw new Error(passkeyErrorMessage(e));
      }
      try {
        if (address && sessions.money.address !== address) {
          sessions.game.end();
          throw new Error("That passkey belongs to a different account.");
        }
        adopt(sessions);
        const signature = await sessions.money.account.signMessage({ message: message(sessions.money.address) });
        return { address: sessions.money.address, signature };
      } finally {
        sessions.money.end();
      }
    },
    [address, adopt]
  );

  const gameKeyTopUp = useCallback(async (key: `0x${string}`) => {
    const balance = await publicClient.getBalance({ address: key });
    return balance >= GAME_KEY_GAS_TARGET ? 0n : GAME_KEY_GAS_TARGET - balance;
  }, []);

  const value = useMemo(
    () => ({ address, gameKey, unlocked, returning, busy, onboarding, signUp, unlock, lock, signOut, sendGame, sendMoney, signNote, gameKeyTopUp }),
    [address, gameKey, unlocked, returning, busy, onboarding, signUp, unlock, lock, signOut, sendGame, sendMoney, signNote, gameKeyTopUp]
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDegenAccount() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useDegenAccount must be used inside <AccountProvider>");
  return ctx;
}
