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
  chess: "0xa3790971d95e56dab96ef2d853e93b27f5f369b7",
  token: "0xfbf011ba1f7d08651181b5eebabb7048596de9de",
  /** ChessReferee: receives verdicts from the Chainlink CRE workflow and settles games. */
  referee: "0xe165e05a282bc98c223b7e40a377171e979b2870",
  /** PlayerNames: usernames, shared across game redeployments. */
  names: "0xeeff1b2601b45472ea746527e9482a882a36f114",
  /** Tournaments: a register of round-robin leagues (holds no money). */
  tournaments: "0x9747bffe7d7a8d46efdeb57926a563a514de8c05",
  /** ChessRatings: chess.com ratings brought on-chain by the rating workflow (Chainlink CRE). */
  ratings: "0xd06d7d6c4de3aedd13c781e1fb3580464c863c60",
} as const;
