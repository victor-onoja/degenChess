import { hardhat, monad, monadTestnet } from "wagmi/chains";
import { MONAD_MAINNET, MONAD_TESTNET } from "./deployments";

// NEXT_PUBLIC_CHAIN=localhost points the app at `npx hardhat node` (addresses from .env.local, see
// .env.example). Anything else uses the Monad testnet deployment recorded in src/deployments.ts.
// NEXT_PUBLIC_CHAIN=monad points the app at Monad mainnet (addresses in MONAD_MAINNET): real USDC,
// no faucet, and players bring their own MON for gas.
export const IS_LOCAL = process.env.NEXT_PUBLIC_CHAIN === "localhost";
export const IS_MAINNET = process.env.NEXT_PUBLIC_CHAIN === "monad";
export const CHAIN = IS_LOCAL ? hardhat : IS_MAINNET ? monad : monadTestnet;
const LIVE = IS_MAINNET ? MONAD_MAINNET : MONAD_TESTNET;

const address = (local: string | undefined, live: string) => ((IS_LOCAL ? local : live) ?? "") as `0x${string}`;
export const CONTRACT_ADDRESS = address(process.env.NEXT_PUBLIC_CONTRACT_ADDRESS, LIVE.chess);
export const TOKEN_ADDRESS = address(process.env.NEXT_PUBLIC_TOKEN_ADDRESS, LIVE.token);
export const NAMES_ADDRESS = address(process.env.NEXT_PUBLIC_NAMES_ADDRESS, LIVE.names);
export const TOURNAMENTS_ADDRESS = address(process.env.NEXT_PUBLIC_TOURNAMENTS_ADDRESS, LIVE.tournaments);
export const RATINGS_ADDRESS = address(process.env.NEXT_PUBLIC_RATINGS_ADDRESS, LIVE.ratings);
/** Block explorer for links to the contract and transactions. */
export const EXPLORER_URL = CHAIN.blockExplorers?.default.url ?? "";

/** The community's Discord invite, shown in the footer and the feedback form when set. */
export const DISCORD_URL = /^https:\/\/discord\.(gg|com)\//.test(process.env.NEXT_PUBLIC_DISCORD_URL ?? "") ? process.env.NEXT_PUBLIC_DISCORD_URL! : "";

/** Who runs the site and how to reach them, for the terms and privacy pages. */
export const OPERATOR = process.env.NEXT_PUBLIC_OPERATOR ?? "";
export const CONTACT_EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "") ? process.env.NEXT_PUBLIC_CONTACT_EMAIL! : "";

export const TOKEN_SYMBOL = process.env.NEXT_PUBLIC_TOKEN_SYMBOL ?? (IS_MAINNET ? "USDC" : "tUSD");
export const TOKEN_DECIMALS = Number(process.env.NEXT_PUBLIC_TOKEN_DECIMALS ?? 6);
/** The testnet stake token (MockUSD) lets anyone mint; hide the faucet for a real stablecoin. */
export const TOKEN_MINTABLE = !IS_MAINNET && process.env.NEXT_PUBLIC_TOKEN_MINTABLE !== "false";

/** Where each network's site lives. Passkeys belong to a hostname, so accounts don't carry between them. */
export const MAINNET_URL = process.env.NEXT_PUBLIC_MAINNET_URL ?? "https://awaychess.com";
export const TESTNET_URL = process.env.NEXT_PUBLIC_TESTNET_URL ?? "https://test.awaychess.com";
/** On the test site, point players at the real-money site. Off until launch: set NEXT_PUBLIC_MAINNET_LIVE=true. */
export const MAINNET_LIVE = process.env.NEXT_PUBLIC_MAINNET_LIVE === "true";
/**
 * Who settles checkmates and draws: "chainlink" (the CRE workflow behind ChessReferee) or "server" (our
 * referee service calling arbitrate). Mainnet launches with the server referee, so that is its default.
 */
export const REFEREE_KIND = (process.env.NEXT_PUBLIC_REFEREE ?? (IS_MAINNET ? "server" : "chainlink")) === "server" ? "server" : "chainlink";
