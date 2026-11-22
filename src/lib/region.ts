import { useQuery } from "@tanstack/react-query";

/**
 * Whether staking is offered where the player is (see /api/region): true, false, or null while the
 * answer is on its way. Treat null as "not yet" (keep staking buttons disabled) but say nothing about it.
 */
export function useStakingAllowed(): boolean | null {
  const { data } = useQuery<{ allowed: boolean }>({
    queryKey: ["region"],
    queryFn: async () => (await fetch("/api/region")).json(),
    staleTime: 60 * 60 * 1000,
  });
  return data ? data.allowed : null;
}

export const REGION_MESSAGE = "Staking isn't offered where you are. You can still watch games and use the practice board.";
