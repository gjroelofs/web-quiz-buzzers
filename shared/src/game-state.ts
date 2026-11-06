// Shared between server (authoritative writer) and client (read-only renderer).

// Note: a separate "QUESTION_REVEAL" phase used to sit between ROUND_INTRO
// and BUZZ_OPEN, but it caused two problems: phones rendered the buzz UI
// during it (since BUZZ_OPEN was visually identical) and the host had to
// click an extra "Open Buzzers" button. The question text + answer cards
// now stagger in client-side during BUZZ_OPEN itself — buzzes are accepted
// from the moment the screen mounts.
export type GamePhase =
  | "LOBBY"
  | "ROUND_INTRO"
  | "BUZZ_OPEN"
  | "ANSWER_LOCK"
  | "REVEAL"
  | "SCOREBOARD"
  | "FINAL_WAGER"
  | "TIEBREAKER_SCOREBOARD"
  | "TIEBREAKER_ANNOUNCE"
  | "TIEBREAKER_QUESTION"
  | "TIEBREAKER_REVEAL"
  | "WINNER";

export type DeviceType = "phone" | "buzz";

// Round mechanic/scoring selector. Must match RoundType in pack-types.ts.
// The engine + client branch on this, never on the round's numeric position.
export type RoundType = "buzz" | "speed" | "wager";

// 1-based ordered position of the current round within the pack's round list.
export type RoundIndex = number;

// Presentational metadata about a round, broadcast to clients so they can
// render titles and pick mechanic-specific UI off the type.
export interface RoundMeta {
  title: string;
  type: RoundType;
}

export interface BuzzSlot {
  dongleId: number;
  controllerIndex: number; // 0..3
}

export interface Player {
  id: string;
  name: string;
  deviceType: DeviceType;
  buzzSlot?: BuzzSlot;
  score: number;
  connected: boolean;
  joinedAt: number;
}

// Public projection of a question — `correct` is omitted until phase = REVEAL
// to prevent clients from snooping the answer in devtools.
export interface QuestionPublic {
  text: string;
  answers: string[];
  category?: string;
  media?: { type: "image" | "audio"; src: string } | null;
}

export interface SpeedRoundAnswer {
  choice: number; // 0..3
  timestamp: number;
}

export interface RevealResult {
  correctIndex: number;
  scoreDeltas: Record<string, number>;
  buzzedPlayerId?: string;
  buzzedAnswer?: number;
  buzzedCorrect?: boolean;
}

export interface GameState {
  roomCode: string;
  hostId: string;
  phase: GamePhase;
  players: Player[];
  packId?: string;
  // Ordered round metadata for the loaded pack (titles + types). Set at
  // START_GAME, used by client screens for labels and mechanic-specific UI.
  rounds?: RoundMeta[];
  currentRound: RoundIndex; // 1-based position into `rounds`
  currentRoundType: RoundType;
  // Resolved per-round timer windows (ms) for the current round, after
  // applying the pack's overrides + defaults. Drive both server timers and
  // the client countdown bars. Which ones matter depends on the round type.
  roundTimers?: {
    buzzOpenMs: number;
    answerMs: number;
    stealMs: number;
    wagerMs: number;
  };
  questionIndex: number;
  currentQuestion?: QuestionPublic;
  buzzedPlayerId?: string;
  buzzWindowEndsAt?: number;
  lockedOutPlayerIds: string[];
  speedRoundAnswers?: Record<string, SpeedRoundAnswer>;
  wagers?: Record<string, number>;
  lastReveal?: RevealResult;
  wrongAnswers?: number[];
  answerMap?: number[]; // shuffled index → original index; server-only, stripped before broadcast
  paused?: boolean;
  autoAdvanceAt?: number;
  startedAt?: number;
  tiebreakerPlayerIds?: string[];
}
