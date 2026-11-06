// All scoring math + round timing constants. Pure functions so the round
// engine and any future unit tests share one source of truth.

// R1 — Classic Buzz-In
export const R1_BASELINE = 100;
export const R1_STEAL_BONUS_MULTIPLIER = 1.5; // stealer earns 1.5× baseline = 150
export const R1_ORIGINAL_PENALTY_ON_STEAL = 50; // taken from original buzzer when steal succeeds
export const R1_STEAL_WRONG_PENALTY = 50; // stealer loses on wrong steal

// R3 — legacy picture scoring (2× baseline). No longer used after the
// classic/picture merge into `buzz`; kept for reference only.
export const R3_BASELINE = 200;
export const R3_STEAL_BONUS_MULTIPLIER = 1.5; // 200 × 1.5 = 300
export const R3_ORIGINAL_PENALTY_ON_STEAL = 100;
export const R3_STEAL_WRONG_PENALTY = 100;

// R2 — Speed Round
export const R2_BASELINE = 100;
export const R2_WINDOW_MS = 10_000; // legacy fixed window (kept for reference)
export const R2_MIN_CORRECT_REWARD = 10;

// Per-round configurable timer windows. Each round may override its relevant
// windows via `*Seconds` fields; omitted ones fall back to these defaults.
// All overrides are clamped to [1s, 60s].
export const SPEED_ANSWER_DEFAULT_MS = 12_000; // speed: answerSeconds
export const WINDOW_OVERRIDE_MIN_MS = 1_000;
export const WINDOW_OVERRIDE_MAX_MS = 60_000;

// Generic clamp: resolve an optional authored seconds value to ms, applying
// the given default when omitted and clamping to [1s, 60s].
export function clampWindowMs(seconds: number | undefined, defaultMs: number): number {
  if (seconds == null) return defaultMs;
  const ms = seconds * 1000;
  return Math.max(WINDOW_OVERRIDE_MIN_MS, Math.min(ms, WINDOW_OVERRIDE_MAX_MS));
}

// Final — Wager Round
export const FINAL_WAGER_WINDOW_MS = 20_000;
export const FINAL_ANSWER_WINDOW_MS = 15_000;

// Phase windows
export const BUZZ_ANSWER_WINDOW_MS = 5_000;
export const STEAL_ANSWER_WINDOW_MS = 3_000;
export const QUESTION_REVEAL_AUTO_ADVANCE_MS = 3_000;
export const ROUND_INTRO_AUTO_ADVANCE_MS = 3_000;
export const SCOREBOARD_AUTO_ADVANCE_MS = 20_000;
export const REVEAL_AUTO_ADVANCE_MS = 6_000;

// Buzz-open windows (max idle wait before auto-reveal). For R1/R3 this lets
// us not stall forever if nobody buzzes; clients may also trigger via host.
export const BUZZ_OPEN_IDLE_MS = 15_000;

// Tiebreaker
export const TIEBREAKER_SCOREBOARD_MS = 5_000;
export const TIEBREAKER_ANNOUNCE_MS = 5_000;
export const TIEBREAKER_WINDOW_MS = 10_000;

export interface RoundParams {
  baseline: number;
  stealMultiplier: number;
  originalPenaltyOnSteal: number;
  stealWrongPenalty: number;
}

export const R1_PARAMS: RoundParams = {
  baseline: R1_BASELINE,
  stealMultiplier: R1_STEAL_BONUS_MULTIPLIER,
  originalPenaltyOnSteal: R1_ORIGINAL_PENALTY_ON_STEAL,
  stealWrongPenalty: R1_STEAL_WRONG_PENALTY,
};

export const R3_PARAMS: RoundParams = {
  baseline: R3_BASELINE,
  stealMultiplier: R3_STEAL_BONUS_MULTIPLIER,
  originalPenaltyOnSteal: R3_ORIGINAL_PENALTY_ON_STEAL,
  stealWrongPenalty: R3_STEAL_WRONG_PENALTY,
};

// Computes a Speed Round answer score. Linear decay from baseline at t=0
// to MIN_CORRECT_REWARD as the window approaches the cap. Wrong = 0.
// `windowMs` is the round's configured answer window; the decay stretches
// across the whole window, so "faster = more" holds for any window length.
export function computeR2Score(
  correct: boolean,
  elapsedMs: number,
  windowMs: number = SPEED_ANSWER_DEFAULT_MS,
): number {
  if (!correct) return 0;
  const safeWindow = Math.max(1, windowMs);
  const clampedElapsed = Math.max(0, Math.min(elapsedMs, safeWindow));
  const ratio = 1 - clampedElapsed / safeWindow;
  return Math.max(R2_MIN_CORRECT_REWARD, Math.round(R2_BASELINE * ratio));
}

// Resolves the "what does each round play like" config for a given round type.
// Returns null for "wager" (Final) which uses its own wager logic, and for
// "speed" which uses computeR2Score rather than buzz/steal params.
import type { RoundType } from "./game-state";

export function paramsForRoundType(type: RoundType): RoundParams | null {
  if (type === "buzz") return R1_PARAMS;
  return null;
}

// Optional per-round timer overrides, authored in the pack (seconds).
// Which fields apply depends on the round type:
//   buzz  : buzzOpenSeconds, answerSeconds, stealSeconds
//   speed : answerSeconds
//   wager : wagerSeconds, answerSeconds
// Unrelated fields are ignored for a given type.
export interface RoundTimerOverrides {
  answerSeconds?: number;
  buzzOpenSeconds?: number;
  stealSeconds?: number;
  wagerSeconds?: number;
}

// Fully-resolved timer windows (ms) for a round, after applying overrides +
// defaults + clamping. Only the fields meaningful for the round's type are
// used by the engine, but all are resolved for simplicity.
export interface ResolvedRoundTimers {
  buzzOpenMs: number; // buzz: time to buzz in
  answerMs: number; // buzz: answer-after-buzz; speed/wager: answer window
  stealMs: number; // classic/picture: steal answer window
  wagerMs: number; // wager: time to place a bet
}

// Resolves all timer windows for a round from its type + optional overrides.
// `answerSeconds` maps to the type's "answer" window and so carries a
// type-specific default (speed 12s, buzz 5s, wager 15s).
export function resolveRoundTimers(
  type: RoundType,
  o: RoundTimerOverrides | undefined,
): ResolvedRoundTimers {
  const ov = o ?? {};
  const answerDefaultMs =
    type === "speed"
      ? SPEED_ANSWER_DEFAULT_MS
      : type === "wager"
        ? FINAL_ANSWER_WINDOW_MS
        : BUZZ_ANSWER_WINDOW_MS;
  return {
    buzzOpenMs: clampWindowMs(ov.buzzOpenSeconds, BUZZ_OPEN_IDLE_MS),
    answerMs: clampWindowMs(ov.answerSeconds, answerDefaultMs),
    stealMs: clampWindowMs(ov.stealSeconds, STEAL_ANSWER_WINDOW_MS),
    wagerMs: clampWindowMs(ov.wagerSeconds, FINAL_WAGER_WINDOW_MS),
  };
}
