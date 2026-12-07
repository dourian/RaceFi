import {
  createContext,
  useContext,
  ReactNode,
  useEffect,
  useState,
} from "react";
import { timeManager } from "../helpers/timeManager";
import { ApiService } from "../services/apiService";
import { UserBalanceService } from "../services/userBalanceService";
import {
  UserChallengeStatus,
  ChallengeRunData,
  ChallengeService,
} from "../services/challengeService";
import { useAuth } from "./authContext";

interface ChallengeContextType {
  userChallengeStatuses: UserChallengeStatus[];
  joinChallenge: (challengeId: string) => void;
  startChallengeRun: (challengeId: string) => void;
  completeChallengeRun: (
    challengeId: string,
    runData: ChallengeRunData,
  ) => void;
  getChallengeStatus: (challengeId: string) => UserChallengeStatus;
  resetChallenge: (challengeId: string) => void;
  resetAllChallenges: () => void;
  getUserStats: () => Promise<{
    totalWins: number;
    totalEarnings: number;
    totalDistance: number;
    winRate: number;
  }>;
  refreshChallengeStatuses: () => Promise<void>;
}

const ChallengeContext = createContext<ChallengeContextType | undefined>(
  undefined,
);

export const useChallenge = () => {
  const context = useContext(ChallengeContext);
  if (context === undefined) {
    throw new Error("useChallenge must be used within a ChallengeProvider");
  }
  return context;
};

export const ChallengeProvider: React.FC<{ children: ReactNode }> = ({
  children,
}) => {
  const { user } = useAuth();
  const [userChallengeStatuses, setUserChallengeStatuses] = useState<
    UserChallengeStatus[]
  >([]);

  // Exposed refresher to hydrate statuses from backend
  const refreshChallengeStatuses = async () => {
    try {
      const attendees = await ApiService.listCurrentUserAttendees();
      if (!attendees.length) return;
      setUserChallengeStatuses((prev) => {
        const map = new Map(prev.map((s) => [s.challengeId, s] as const));

        const rank = (s: string) =>
          (
            ({
              "not-joined": 0,
              joined: 1,
              "in-progress": 2,
              completed: 3,
              cashOut: 4,
            }) as const
          )[(s as any) || "not-joined"] ?? 0;

        attendees.forEach((a: any) => {
          const cid = String(a.challenge_id ?? a.challengeId ?? a.id);
          const existing = map.get(cid);

          // Normalize server status -> app status
          const raw = String(a.status || "").toLowerCase();
          let serverStatus: "joined" | "in-progress" | "completed" | "cashOut" =
            "joined";
          if (raw === "in-progress") serverStatus = "in-progress";
          else if (raw === "completed") serverStatus = "completed";
          else if (
            raw === "cashout" ||
            raw === "cashed_out" ||
            raw === "cash_out"
          )
            serverStatus = "cashOut";

          const current = existing ?? {
            ...ChallengeService.createInitialStatus(cid),
          };
          const nextStatus =
            rank(serverStatus) > rank(current.status)
              ? serverStatus
              : current.status;

          const winnerRewards =
            typeof a.winner_rewards === "number"
              ? a.winner_rewards
              : typeof a.prize_amount === "number"
                ? a.prize_amount
                : typeof a.prize === "number"
                  ? a.prize
                  : current.winnerRewards;

          const cashedOutAt = a.cashed_out_at
            ? new Date(a.cashed_out_at)
            : current.cashedOutAt;
          const completedAt = a.completed_at
            ? new Date(a.completed_at)
            : (current as any).completedAt;
          const serverDurationSeconds =
            typeof a.duration_seconds === "number"
              ? a.duration_seconds
              : (current as any).serverDurationSeconds;

          map.set(cid, {
            ...current,
            challengeId: cid,
            status: nextStatus as any,
            joinedAt:
              current.joinedAt ||
              (a.joined_at ? new Date(a.joined_at) : new Date()),
            isWinner: (winnerRewards || 0) > 0,
            winnerRewards,
            cashedOutAt,
            completedAt,
            serverDurationSeconds,
          } as any);

          // Auto-credit winnings to local balance once when server shows cashOut with rewards
          try {
            if (winnerRewards > 0) {
              const bal = UserBalanceService.getBalance();
              const alreadyCredited = bal.transactions.some(
                (t) => t.type === "win" && t.challengeId === cid,
              );
              if (!alreadyCredited) {
                const name = a.challenge_name || a.name || cid;
                UserBalanceService.addWinnings(
                  cid,
                  String(name),
                  Number(winnerRewards),
                );
              }
            }
          } catch {}
        });

        return Array.from(map.values());
      });
    } catch (e) {
      console.warn(
        "Failed to hydrate challenge statuses:",
        (e as any)?.message || e,
      );
    }
  };

  // Hydrate joined challenges from backend on mount or when user changes
  useEffect(() => {
    refreshChallengeStatuses();
  }, [user?.id]);

  const joinChallenge = (challengeId: string) => {
    setUserChallengeStatuses((prev) => {
      const existingIndex = prev.findIndex(
        (status) => status.challengeId === challengeId,
      );
      const newStatus = ChallengeService.joinChallenge(challengeId);

      if (existingIndex >= 0) {
        const updated = [...prev];
        updated[existingIndex] = newStatus;
        return updated;
      }

      return [...prev, newStatus];
    });
  };

  const startChallengeRun = (challengeId: string) => {
    setUserChallengeStatuses((prev) => {
      const updated = [...prev];
      const existingIndex = updated.findIndex(
        (status) => status.challengeId === challengeId,
      );

      if (existingIndex >= 0) {
        updated[existingIndex] = ChallengeService.startChallengeRun(
          updated[existingIndex],
        );
      }

      return updated;
    });
  };

  const completeChallengeRun = (
    challengeId: string,
    runData: ChallengeRunData,
  ) => {
    setUserChallengeStatuses((prev) => {
      const updated = [...prev];
      const existingIndex = updated.findIndex(
        (status) => status.challengeId === challengeId,
      );

      if (existingIndex >= 0) {
        updated[existingIndex] = ChallengeService.completeChallengeRun(
          updated[existingIndex],
          runData,
        );
      } else {
        // If somehow not in list, add as completed
        const initialStatus = ChallengeService.createInitialStatus(challengeId);
        const completedStatus = ChallengeService.completeChallengeRun(
          initialStatus,
          runData,
        );
        updated.push(completedStatus);
      }

      return updated;
    });
  };

  const getChallengeStatus = (challengeId: string): UserChallengeStatus => {
    const existingStatus = userChallengeStatuses.find(
      (status) => status.challengeId === challengeId,
    );
    return existingStatus || ChallengeService.createInitialStatus(challengeId);
  };

  const resetChallenge = (challengeId: string) => {
    setUserChallengeStatuses((prev) => {
      return prev.filter((status) => status.challengeId !== challengeId);
    });
  };

  const resetAllChallenges = () => {
    setUserChallengeStatuses([]);
    // Reset time back to real time when resetting all challenges
    timeManager.resetToRealTime();
  };

  const getUserStats = async () => {
    const challenges = await ApiService.getChallenges();

    // Count wins if winnerRewards > 0
    const winStatuses = userChallengeStatuses.filter(
      (s) => (s.winnerRewards ?? 0) > 0,
    );

    // Completed or better (for distance): completed, cashOut
    const completedOrBetter = userChallengeStatuses.filter(
      (s) => s.status === "completed" || s.status === "cashOut",
    );

    const totalWins = winStatuses.length;
    const totalEarnings = userChallengeStatuses.reduce(
      (sum, s) => sum + ((s.winnerRewards as number) || 0),
      0,
    );

    const distMap = new Map(
      challenges.map((c: any) => [c.id, c.distanceKm] as const),
    );
    const totalDistance = completedOrBetter.reduce((sum, s) => {
      const d = distMap.get(s.challengeId as any) || 0;
      return sum + d;
    }, 0);

    const totalJoined = userChallengeStatuses.length;
    const winRate = totalJoined > 0 ? (totalWins / totalJoined) * 100 : 0;

    return {
      totalWins,
      totalEarnings,
      totalDistance,
      winRate: Math.round(winRate),
    };
  };

  const value: ChallengeContextType = {
    userChallengeStatuses,
    joinChallenge,
    startChallengeRun,
    completeChallengeRun,
    getChallengeStatus,
    resetChallenge,
    resetAllChallenges,
    getUserStats,
    refreshChallengeStatuses,
  };

  return (
    <ChallengeContext.Provider value={value}>
      {children}
    </ChallengeContext.Provider>
  );
};

export default ChallengeProvider;
