// Live contract addresses. Update after `npm run deploy:monad-testnet`
// (and keep cre/referee/config.staging.json in step).
/** Monad mainnet (chain 143): filled in by the mainnet deploy. Empty until then. */
export const MONAD_MAINNET = {
  chess: "",
  /** USDC on Monad: take the address from Circle's official list. */
  token: "",
  referee: "",
  names: "",
  tournaments: "",
  ratings: "",
} as const;

export const MONAD_TESTNET = {
  chess: "0x337bfaa29b2c0f3b8b248a3cf5e689d08c9a3dac",
  token: "0xfbf011ba1f7d08651181b5eebabb7048596de9de",
  /** ChessReferee: receives verdicts from the Chainlink CRE workflow and settles games. */
  referee: "0x341387dfd6b7abb890dcbac335744b76af683904",
  /** PlayerNames: usernames, shared across game redeployments. */
  names: "0xeeff1b2601b45472ea746527e9482a882a36f114",
  /** Tournaments: a register of round-robin leagues (holds no money). */
  tournaments: "0x2fbb317bf054877596f60c1df0410d7ffd2d209e",
  /** ChessRatings: chess.com ratings brought on-chain by the rating workflow (Chainlink CRE). */
  ratings: "0xd06d7d6c4de3aedd13c781e1fb3580464c863c60",
} as const;
