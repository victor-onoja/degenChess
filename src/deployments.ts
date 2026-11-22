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
  chess: "0x08e23583ae2f9acc2c104762cb6c3175c25e4861",
  token: "0xfbf011ba1f7d08651181b5eebabb7048596de9de",
  /** ChessReferee: receives verdicts from the Chainlink CRE workflow and settles games. */
  referee: "0x4a49e18a34e3a5e2701837c2b8de3a257bc9ac53",
  /** PlayerNames: usernames, shared across game redeployments. */
  names: "0xeeff1b2601b45472ea746527e9482a882a36f114",
  /** Tournaments: a register of round-robin leagues (holds no money). */
  tournaments: "0xe00030c4c303c8952d2ef1e22f1e1e3131509d7a",
  /** ChessRatings: chess.com ratings brought on-chain by the rating workflow (Chainlink CRE). */
  ratings: "0xd06d7d6c4de3aedd13c781e1fb3580464c863c60",
} as const;
