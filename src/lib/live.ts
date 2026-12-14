import { useEffect, useRef } from "react";
import { numberToHex, webSocket } from "viem";
import { useReadContracts } from "wagmi";
import { CHAIN } from "../config";
import { chessContract, POLL_MS, Status, toGameInfo } from "./contract";

// A game as it is played. The node tells us the moment something happens in the game, so the opponent's
// move shows at once; asking every second as well covers a dropped connection. It was every 4 seconds,
// which in blitz cost each player a couple of seconds of clock on every move.

const LIVE_MS = 1000;
const WS_URL = (CHAIN.rpcUrls.default as { webSocket?: readonly string[] }).webSocket?.[0] ?? CHAIN.rpcUrls.default.http[0].replace(/^http/, "ws");
const RETRY_MS = 3000;

/** Everything that changes while a game is on, read together so the board and the clocks always agree. */
export function useLiveGame(gameId: bigint) {
  const read = <T extends "getGame" | "getMoves" | "getClock" | "getGameKeys">(functionName: T) => ({ ...chessContract, functionName, args: [gameId] as const });
  const { data, isLoading, refetch } = useReadContracts({
    contracts: [read("getGame"), read("getMoves"), read("getClock"), read("getGameKeys")] as const,
    query: {
      refetchInterval: (q) => {
        const status = (q.state.data as any)?.[0]?.result?.[5];
        return status === Status.Active || status === Status.Open ? LIVE_MS : POLL_MS;
      },
    },
  });

  // Public nodes sit behind a load balancer, so an answer can be a block older than the one before it.
  // Going back a move would make the board jump, so an older answer is ignored unless it lasts.
  const latest = useRef<{ id: bigint; data: typeof data; moves: number; olderSince: number } | null>(null);
  const moves = data?.[1].result?.length ?? -1;
  const last = latest.current?.id === gameId ? latest.current : null;
  if (data && data !== last?.data) {
    if (last && moves < last.moves) last.olderSince ||= Date.now();
    if (!last || moves >= last.moves || Date.now() - last.olderSince > 5000) latest.current = { id: gameId, data, moves, olderSince: 0 };
  } else if (last) {
    last.olderSince = 0;
  }
  const shown = latest.current?.id === gameId ? latest.current.data : undefined;

  const refresh = useRef(refetch);
  refresh.current = refetch;
  const status = shown?.[0].result?.[5];
  const on = status === Status.Active || status === Status.Open;
  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let stop: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      clearTimeout(retry);
      if (!stopped) retry = setTimeout(listen, RETRY_MS);
    };
    const listen = () => {
      webSocket(WS_URL)({ chain: CHAIN })
        .value!.subscribe({
          // Every event of the game carries its number as the first indexed value.
          params: ["logs", { address: chessContract.address, topics: [null, numberToHex(gameId, { size: 32 })] }] as any,
          onData: () => {
            void refresh.current();
            // Once more, in case that read reached a node that had not seen the block yet.
            setTimeout(() => !stopped && void refresh.current(), 300);
          },
          onError: again,
        })
        .then(({ unsubscribe }) => {
          stop = () => void unsubscribe().catch(() => undefined);
          if (stopped) stop();
        })
        .catch(again);
    };
    listen();
    return () => {
      stopped = true;
      clearTimeout(retry);
      stop?.();
    };
  }, [on, gameId]);

  const info = shown?.[0].result;
  return {
    game: info ? toGameInfo(info) : undefined,
    moves: shown?.[1].result,
    clock: shown?.[2].result,
    gameKeys: shown?.[3].result,
    isLoading,
    refetch,
  };
}
