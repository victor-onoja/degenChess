import { maxUint256 } from "viem";
import { publicClient, type Call } from "./account";
import { NAMES_ADDRESS } from "../config";
import { chessContract, tokenContract } from "./contract";
import { namesContract } from "./names";

/**
 * Approve (only if needed) + the paying call, signed together under one passkey prompt.
 * `spender` is the contract taking the money: the game contract unless said otherwise.
 * Nobody sits down without a username: opponents are never shown an address.
 */
export async function withApproval(owner: `0x${string}`, amount: bigint, call: Call, spender: `0x${string}` = chessContract.address): Promise<Call[]> {
  const [allowance, names] = await Promise.all([
    publicClient.readContract({ ...tokenContract, functionName: "allowance", args: [owner, spender] }),
    // If the names can't be read just now, the game goes ahead.
    NAMES_ADDRESS ? publicClient.readContract({ ...namesContract, functionName: "namesOf", args: [[owner]] }).catch(() => null) : null,
  ]);
  if (names && !names[0]) throw new Error("choose a username first");
  const approve: Call = { ...tokenContract, functionName: "approve", args: [spender, maxUint256] };
  return allowance < amount ? [approve, call] : [call];
}
