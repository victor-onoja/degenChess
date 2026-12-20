import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { startMessage } from "./startTime";

const KEY = ["starts"];
// Times set on this device. The answer everyone gets is cached for a few seconds, so ours would briefly vanish without these.
const mine: Record<string, number> = {};

/** The start time each host picked, in unix seconds, by tournament number. Undefined where none was set. */
export function useStartTimes(): (tournament: bigint) => number | undefined {
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: async (): Promise<Record<string, number>> => {
      const res = await fetch("/api/starts");
      if (!res.ok) throw new Error(`start times: ${res.status}`);
      return { ...(await res.json()).starts, ...mine };
    },
    staleTime: 20_000,
    refetchInterval: 60_000,
  });
  return (tournament) => data?.[tournament.toString()];
}

type Sign = (message: string) => Promise<`0x${string}`>;

/** Saves a start time the host signs, and shows it here at once. Throws with a message for the player. */
export function useSetStart() {
  const queryClient = useQueryClient();
  return useCallback(
    async (tournament: bigint, startsAt: number, sign: Sign) => {
      const id = tournament.toString();
      const issuedAt = new Date().toISOString();
      const signature = await sign(startMessage(id, startsAt, issuedAt));
      const res = await fetch("/api/starts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tournament: id, startsAt, issuedAt, signature }) });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Couldn't save the start time.");
      mine[id] = startsAt;
      queryClient.setQueryData(KEY, (old: Record<string, number> | undefined) => ({ ...old, [id]: startsAt }));
    },
    [queryClient]
  );
}

/** "Sun 27 Dec, 19:00" in the visitor's own time. */
export const startLabel = (startsAt: number) =>
  new Date(startsAt * 1000).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** A Date as the value of a datetime-local input, and back (unix seconds, or null). */
export const toInput = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
export const fromInput = (value: string) => {
  const at = value ? Math.floor(new Date(value).getTime() / 1000) : NaN;
  return Number.isFinite(at) ? at : null;
};
