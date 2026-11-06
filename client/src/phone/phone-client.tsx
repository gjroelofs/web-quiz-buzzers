import { useEffect, useState } from "react";
import { gameSession } from "@client/state/game-session";
import { useGameState } from "@client/state/game-store";
import { getRoomCodeFromUrl } from "@client/router";
import { useSettings } from "@client/lib/settings-context";
import { useWakeLock } from "@client/hooks/use-wake-lock";
import { usePreventZoom } from "./use-prevent-zoom";
import { ConnectionPill } from "./components/connection-pill";
import { JoinScreen } from "./screens/join-screen";
import { WaitingScreen } from "./screens/waiting-screen";
import { BuzzScreen } from "./screens/buzz-screen";
import { AnswerScreen } from "./screens/answer-screen";
import { WagerScreen } from "./screens/wager-screen";
import { PhoneRevealScreen } from "./screens/phone-reveal-screen";
import { PhoneScoreboardScreen } from "./screens/phone-scoreboard-screen";
import { PhoneWinnerScreen } from "./screens/phone-winner-screen";
import "./phone-styles.css";

// Root component for the phone player route. Subscribes to game state +
// the local session, and renders the correct subscreen for the current phase.
export function PhoneClient() {
  usePreventZoom();
  const { keepScreenOn } = useSettings();
  useWakeLock(keepScreenOn);
  const state = useGameState();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    gameSession.start();
    const offError = gameSession.onError((e) => setError(`${e.code}: ${e.message}`));
    return offError;
  }, []);

  const stored = gameSession.getStored();
  const me = state && stored ? state.players.find((p) => p.id === stored.playerId) : null;

  let body: React.ReactNode;
  if (state && me) {
    body = <PhaseScreen state={state} me={me} />;
  } else if (stored && !error) {
    // Have a stored session, waiting for reconnect to complete.
    body = (
      <div className="phone-root flex items-center justify-center bg-black text-cyan-300">
        <p className="text-xl font-display tracking-widest opacity-60 animate-pulse">RECONNECTING…</p>
      </div>
    );
  } else {
    body = <JoinScreen initialRoomCode={getRoomCodeFromUrl()} errorMessage={error} />;
  }

  return (
    <>
      <ConnectionPill />
      {body}
    </>
  );
}

function PhaseScreen({ state, me }: { state: ReturnType<typeof useGameState> & object; me: NonNullable<ReturnType<typeof useGameState>>["players"][number] }) {
  const isBuzzer = state.buzzedPlayerId === me.id;
  switch (state.phase) {
    case "LOBBY":
    case "ROUND_INTRO":
      return <WaitingScreen state={state} />;
    case "WINNER":
      return <PhoneWinnerScreen state={state} />;
    case "REVEAL":
      return <PhoneRevealScreen state={state} />;
    case "SCOREBOARD":
      return <PhoneScoreboardScreen state={state} />;
    case "BUZZ_OPEN":
      // Speed round has no buzz step — players tap an answer directly.
      // Classic/picture use the big-red BUZZ button; the buzzer then sees
      // AnswerScreen when the phase moves to ANSWER_LOCK.
      return state.currentRoundType === "speed" ? (
        <AnswerScreen state={state} me={me} />
      ) : (
        <BuzzScreen state={state} me={me} />
      );
    case "ANSWER_LOCK":
      // Wager (Final): every player answers — there's no single buzzer.
      // Classic/picture: only the buzzer answers; everyone else watches.
      if (state.currentRoundType === "wager" || isBuzzer) {
        return <AnswerScreen state={state} me={me} />;
      }
      return <WaitingScreen state={state} message="Locked. Watch the big screen." />;
    case "FINAL_WAGER":
      return <WagerScreen state={state} me={me} />;
    case "TIEBREAKER_SCOREBOARD":
    case "TIEBREAKER_ANNOUNCE":
      return <WaitingScreen state={state} message="Tie-breaker incoming..." />;
    case "TIEBREAKER_QUESTION":
      if (state.tiebreakerPlayerIds?.includes(me.id)) {
        return <AnswerScreen state={state} me={me} />;
      }
      return <WaitingScreen state={state} message="Watch the big screen!" />;
    case "TIEBREAKER_REVEAL":
      return <PhoneRevealScreen state={state} />;
    default:
      return <WaitingScreen state={state} />;
  }
}
