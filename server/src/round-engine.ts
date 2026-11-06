// Round state-transition engine. Called from Room in response to player
// actions (BUZZ, ANSWER, WAGER, NEXT_QUESTION) and timer events.
//
// Each function takes the current GameState + room-private context (the
// pack's RoundPlan) and returns either:
//   - { state, schedule?: { name, delayMs }, clear?: string[] }
// The Room is responsible for actually scheduling the timer.
//
// Mechanic + scoring are driven by the CURRENT ROUND TYPE (state.currentRoundType),
// never by the round's numeric position. Round types:
//   classic  — first-to-buzz, steal on wrong (R1 params)
//   picture  — same mechanic as classic, 2x baseline (R3 params)
//   speed    — everyone answers in a window, faster correct scores more
//   wager    — each player bets then answers (final)

import type {
  GameState,
  Player,
  QuestionPublic,
  RevealResult,
  RoundType,
  SpeedRoundAnswer,
} from "@shared/game-state";
import type { Question, RoundPlan } from "@shared/pack-types";
import {
  BUZZ_ANSWER_WINDOW_MS,
  BUZZ_OPEN_IDLE_MS,
  FINAL_ANSWER_WINDOW_MS,
  FINAL_WAGER_WINDOW_MS,
  REVEAL_AUTO_ADVANCE_MS,
  ROUND_INTRO_AUTO_ADVANCE_MS,
  SCOREBOARD_AUTO_ADVANCE_MS,
  STEAL_ANSWER_WINDOW_MS,
  TIEBREAKER_ANNOUNCE_MS,
  TIEBREAKER_SCOREBOARD_MS,
  TIEBREAKER_WINDOW_MS,
  resolveRoundTimers,
  type ResolvedRoundTimers,
  computeR2Score,
  paramsForRoundType,
} from "@shared/scoring";

export interface EngineResult {
  state: GameState;
  schedule?: { name: string; delayMs: number; event: TimerEvent };
  clear?: string[];
}

// Timer events the engine knows how to react to. The Room turns these into
// real setTimeout callbacks; on fire it calls handleTimerExpired().
export type TimerEvent =
  | "BUZZ_OPEN_IDLE"
  | "BUZZ_ANSWER_WINDOW"
  | "STEAL_ANSWER_WINDOW"
  | "R2_WINDOW"
  | "FINAL_WAGER_WINDOW"
  | "FINAL_ANSWER_WINDOW"
  | "TIEBREAKER_SCOREBOARD"
  | "TIEBREAKER_ANNOUNCE"
  | "TIEBREAKER_WINDOW"
  | "AUTO_ADVANCE";

const ALL_TIMERS: string[] = [
  "BUZZ_OPEN_IDLE",
  "BUZZ_ANSWER_WINDOW",
  "STEAL_ANSWER_WINDOW",
  "R2_WINDOW",
  "FINAL_WAGER_WINDOW",
  "FINAL_ANSWER_WINDOW",
  "TIEBREAKER_SCOREBOARD",
  "TIEBREAKER_ANNOUNCE",
  "TIEBREAKER_WINDOW",
  "AUTO_ADVANCE",
];

// === round-type helpers ====================================================

// Type of a round by its 1-based position. Defaults to "buzz" if out of
// range (defensive; callers generally stay in bounds).
export function roundTypeAt(plan: RoundPlan, round: number): RoundType {
  return plan.rounds[round - 1]?.type ?? "buzz";
}

function questionsForRound(plan: RoundPlan, round: number): Question[] {
  return plan.rounds[round - 1]?.questions ?? [];
}

// Resolves all timer windows for a given 1-based round from its authored
// overrides + type defaults.
function timersForRound(plan: RoundPlan, round: number): ResolvedRoundTimers {
  const r = plan.rounds[round - 1];
  const type = r?.type ?? "buzz";
  return resolveRoundTimers(type, r);
}

// Reads the resolved timers off current state, falling back to the plan if
// state doesn't carry them yet (e.g. a buzz arriving in the same tick).
function currentTimers(state: GameState, plan: RoundPlan): ResolvedRoundTimers {
  return state.roundTimers ?? timersForRound(plan, state.currentRound);
}

function isBuzzMechanic(type: RoundType): boolean {
  return type === "buzz";
}

// === public API ============================================================

// Begins the next question of the current round, OR rolls into the next round.
// Called when host clicks NEXT_QUESTION from REVEAL/SCOREBOARD/ROUND_INTRO,
// and internally on START_GAME.
export function advanceFromIntroOrReveal(
  state: GameState,
  plan: RoundPlan,
): EngineResult {
  const totalRounds = plan.rounds.length;

  // ROUND_INTRO → first question of round. For wager rounds, enter the first
  // wager directly instead of BUZZ_OPEN.
  if (state.phase === "ROUND_INTRO") {
    if (state.currentRoundType === "wager") {
      return enterFinalWager(state, plan, 0);
    }
    return enterQuestionAndOpen(state, plan, /* questionIndex */ 0);
  }

  // SCOREBOARD → next round intro
  if (state.phase === "SCOREBOARD") {
    let nextRound = state.currentRound + 1;
    // Skip rounds with no questions.
    while (nextRound <= totalRounds && questionsForRound(plan, nextRound).length === 0) {
      nextRound += 1;
    }
    if (nextRound > totalRounds) {
      return maybeEnterTiebreaker(state, plan);
    }
    const nextType = roundTypeAt(plan, nextRound);
    // Wager rounds enter via FINAL_WAGER, not ROUND_INTRO.
    if (nextType === "wager") {
      return enterFinalWager(
        { ...state, currentRound: nextRound, currentRoundType: nextType },
        plan,
      );
    }
    return {
      state: {
        ...state,
        phase: "ROUND_INTRO",
        currentRound: nextRound,
        currentRoundType: nextType,
        questionIndex: 0,
        currentQuestion: undefined,
        buzzedPlayerId: undefined,
        buzzWindowEndsAt: undefined,
        lockedOutPlayerIds: [],
        speedRoundAnswers: undefined,
        wagers: undefined,
        lastReveal: undefined,
      },
      clear: ALL_TIMERS,
      schedule: { name: "AUTO_ADVANCE", delayMs: ROUND_INTRO_AUTO_ADVANCE_MS, event: "AUTO_ADVANCE" },
    };
  }

  // REVEAL → next question, or round-end transition
  if (state.phase === "REVEAL") {
    const nextIndex = state.questionIndex + 1;
    const list = questionsForRound(plan, state.currentRound);
    if (nextIndex < list.length) {
      // Wager round: each question gets its own wager phase, not BUZZ_OPEN.
      if (state.currentRoundType === "wager") {
        return enterFinalWager(state, plan, nextIndex);
      }
      return enterQuestionAndOpen(state, plan, nextIndex);
    }
    // End of this round. Last round → tiebreaker check / WINNER. Else SCOREBOARD.
    if (state.currentRound >= totalRounds) {
      return maybeEnterTiebreaker(state, plan);
    }
    return {
      state: { ...state, phase: "SCOREBOARD", currentQuestion: undefined },
      clear: ALL_TIMERS,
      schedule: { name: "AUTO_ADVANCE", delayMs: SCOREBOARD_AUTO_ADVANCE_MS, event: "AUTO_ADVANCE" },
    };
  }
  // From BUZZ_OPEN with no buzzes, host can force a reveal → no scoring.
  if (state.phase === "BUZZ_OPEN") {
    return enterReveal(state, plan, null, null);
  }
  // From ANSWER_LOCK, host can skip → reveal with no scoring.
  if (state.phase === "ANSWER_LOCK") {
    return enterReveal(state, plan, null, null);
  }
  // Tiebreaker reveal → WINNER.
  if (state.phase === "TIEBREAKER_REVEAL") {
    return { state: { ...state, phase: "WINNER" }, clear: ALL_TIMERS };
  }
  // Tiebreaker scoreboard → announce (host skip).
  if (state.phase === "TIEBREAKER_SCOREBOARD") {
    return {
      state: { ...state, phase: "TIEBREAKER_ANNOUNCE" },
      clear: ALL_TIMERS,
      schedule: { name: "TIEBREAKER_ANNOUNCE", delayMs: TIEBREAKER_ANNOUNCE_MS, event: "TIEBREAKER_ANNOUNCE" },
    };
  }
  // Tiebreaker announce → question (host skip).
  if (state.phase === "TIEBREAKER_ANNOUNCE") {
    return enterTiebreakerQuestion(state, plan);
  }
  // Tiebreaker question → resolve (host skip).
  if (state.phase === "TIEBREAKER_QUESTION") {
    return resolveTiebreaker(state, plan);
  }
  // From FINAL_WAGER, host can skip → open the question for answering immediately.
  if (state.phase === "FINAL_WAGER") {
    const wagers = { ...(state.wagers ?? {}) };
    // Give everyone who hasn't wagered a 0 wager.
    for (const p of state.players) {
      if (wagers[p.id] == null) wagers[p.id] = 0;
    }
    return enterFinalQuestion({ ...state, wagers });
  }
  return { state };
}

// Player action: BUZZ. Only valid in BUZZ_OPEN for classic-mechanic rounds
// (classic/picture). For speed/wager, BUZZ is ignored (they use ANSWER).
export function handleBuzz(state: GameState, playerId: string): EngineResult {
  if (state.phase !== "BUZZ_OPEN") return { state };
  if (!isBuzzMechanic(state.currentRoundType)) return { state };
  if (!state.players.some((p) => p.id === playerId)) return { state };
  if (state.lockedOutPlayerIds.includes(playerId)) return { state };
  if (state.buzzedPlayerId) return { state };
  // First valid buzz wins. Lock the question to this player; start answer timer.
  const isSteal = state.lockedOutPlayerIds.length > 0;
  const answerMs = state.roundTimers?.answerMs ?? BUZZ_ANSWER_WINDOW_MS;
  const stealMs = state.roundTimers?.stealMs ?? STEAL_ANSWER_WINDOW_MS;
  const windowMs = isSteal ? stealMs : answerMs;
  return {
    state: {
      ...state,
      phase: "ANSWER_LOCK",
      buzzedPlayerId: playerId,
      buzzWindowEndsAt: Date.now() + windowMs,
    },
    clear: ["BUZZ_OPEN_IDLE"],
    schedule: {
      name: isSteal ? "STEAL_ANSWER_WINDOW" : "BUZZ_ANSWER_WINDOW",
      delayMs: windowMs,
      event: isSteal ? "STEAL_ANSWER_WINDOW" : "BUZZ_ANSWER_WINDOW",
    },
  };
}

// Player action: ANSWER. Behavior depends on phase + round type.
export function handleAnswer(
  state: GameState,
  plan: RoundPlan,
  playerId: string,
  choice: 0 | 1 | 2 | 3,
): EngineResult {
  // Reject choices beyond the current question's answer count.
  if (state.currentQuestion && choice >= state.currentQuestion.answers.length) {
    return { state };
  }
  // Classic/picture ANSWER_LOCK: only the buzzer can answer.
  if (state.phase === "ANSWER_LOCK" && isBuzzMechanic(state.currentRoundType)) {
    if (state.buzzedPlayerId !== playerId) return { state };
    return resolveBuzzAnswer(state, plan, playerId, choice);
  }
  // Speed BUZZ_OPEN: anyone can answer at most once.
  if (state.phase === "BUZZ_OPEN" && state.currentRoundType === "speed") {
    const prior = state.speedRoundAnswers?.[playerId];
    if (prior) return { state };
    const ts = Date.now();
    const next: Record<string, SpeedRoundAnswer> = {
      ...(state.speedRoundAnswers ?? {}),
      [playerId]: { choice, timestamp: ts },
    };
    const allAnswered = state.players.every((p) => next[p.id] != null);
    if (allAnswered) {
      return resolveSpeedRound(
        { ...state, speedRoundAnswers: next },
        plan,
      );
    }
    return { state: { ...state, speedRoundAnswers: next } };
  }
  // Wager ANSWER_LOCK: collect from each player.
  if (state.phase === "ANSWER_LOCK" && state.currentRoundType === "wager") {
    const prior = state.speedRoundAnswers?.[playerId];
    if (prior) return { state };
    const ts = Date.now();
    const next: Record<string, SpeedRoundAnswer> = {
      ...(state.speedRoundAnswers ?? {}),
      [playerId]: { choice, timestamp: ts },
    };
    const allAnswered = state.players.every((p) => next[p.id] != null);
    if (allAnswered) {
      return resolveFinalAnswer({ ...state, speedRoundAnswers: next }, plan);
    }
    return { state: { ...state, speedRoundAnswers: next } };
  }
  // Tiebreaker speed question: only tied players answer.
  if (state.phase === "TIEBREAKER_QUESTION") {
    if (!state.tiebreakerPlayerIds?.includes(playerId)) return { state };
    const prior = state.speedRoundAnswers?.[playerId];
    if (prior) return { state };
    const ts = Date.now();
    const next: Record<string, SpeedRoundAnswer> = {
      ...(state.speedRoundAnswers ?? {}),
      [playerId]: { choice, timestamp: ts },
    };
    const allAnswered = state.tiebreakerPlayerIds.every((id) => next[id] != null);
    if (allAnswered) {
      return resolveTiebreaker({ ...state, speedRoundAnswers: next }, plan);
    }
    return { state: { ...state, speedRoundAnswers: next } };
  }
  return { state };
}

// Player action: WAGER. Only valid in FINAL_WAGER phase.
export function handleWager(
  state: GameState,
  playerId: string,
  amount: number,
): EngineResult {
  if (state.phase !== "FINAL_WAGER") return { state };
  if (state.wagers && state.wagers[playerId] != null) return { state };
  const player = state.players.find((p) => p.id === playerId);
  if (!player) return { state };
  // Clamp 0..score to defend against a malicious client.
  const clamped = Math.max(0, Math.min(amount, player.score));
  const wagers = { ...(state.wagers ?? {}), [playerId]: clamped };
  const allWagered = state.players.every((p) => wagers[p.id] != null);
  if (!allWagered) return { state: { ...state, wagers } };
  // Everyone wagered — open the question for answering.
  return enterFinalQuestion({ ...state, wagers });
}

// Server-fired event: a scheduled timer reached its deadline.
export function handleTimerExpired(
  state: GameState,
  plan: RoundPlan,
  event: TimerEvent,
): EngineResult {
  switch (event) {
    case "BUZZ_OPEN_IDLE":
      // No one buzzed in time → reveal with no scoring.
      if (state.phase !== "BUZZ_OPEN") return { state };
      return enterReveal(state, plan, null, null);
    case "BUZZ_ANSWER_WINDOW":
      // Buzzer didn't answer in time → counts as wrong (can be stolen).
      if (state.phase !== "ANSWER_LOCK") return { state };
      if (!isBuzzMechanic(state.currentRoundType)) return { state };
      return openSteal(state, plan);
    case "STEAL_ANSWER_WINDOW":
      // Stealer didn't answer in time → treat as wrong, allow further steals.
      if (state.phase !== "ANSWER_LOCK") return { state };
      return openSteal(state, plan);
    case "R2_WINDOW":
      // Speed round window over → score whoever answered.
      if (state.phase !== "BUZZ_OPEN" || state.currentRoundType !== "speed") return { state };
      return resolveSpeedRound(state, plan);
    case "FINAL_WAGER_WINDOW":
      // Auto-zero any wagers not submitted, then proceed.
      if (state.phase !== "FINAL_WAGER") return { state };
      return autoCompleteFinalWagers(state);
    case "FINAL_ANSWER_WINDOW":
      // Auto-resolve final answers (any non-answers counted as 'no answer' → wrong).
      if (state.phase !== "ANSWER_LOCK" || state.currentRoundType !== "wager") return { state };
      return resolveFinalAnswer(state, plan);
    case "AUTO_ADVANCE":
      // Auto-advance from ROUND_INTRO, REVEAL, or SCOREBOARD.
      if (state.phase === "ROUND_INTRO" || state.phase === "REVEAL" || state.phase === "SCOREBOARD") {
        return advanceFromIntroOrReveal(state, plan);
      }
      if (state.phase === "TIEBREAKER_REVEAL") {
        return { state: { ...state, phase: "WINNER" }, clear: ALL_TIMERS };
      }
      return { state };
    case "TIEBREAKER_SCOREBOARD":
      if (state.phase !== "TIEBREAKER_SCOREBOARD") return { state };
      return {
        state: { ...state, phase: "TIEBREAKER_ANNOUNCE" },
        clear: ALL_TIMERS,
        schedule: { name: "TIEBREAKER_ANNOUNCE", delayMs: TIEBREAKER_ANNOUNCE_MS, event: "TIEBREAKER_ANNOUNCE" },
      };
    case "TIEBREAKER_ANNOUNCE":
      if (state.phase !== "TIEBREAKER_ANNOUNCE") return { state };
      return enterTiebreakerQuestion(state, plan);
    case "TIEBREAKER_WINDOW":
      if (state.phase !== "TIEBREAKER_QUESTION") return { state };
      return resolveTiebreaker(state, plan);
  }
}

// === internal helpers ======================================================

// Returns the display index of the correct answer given the shuffle map.
function shuffledCorrect(state: GameState, originalCorrect: number): number {
  if (!state.answerMap) return originalCorrect;
  const idx = state.answerMap.indexOf(originalCorrect);
  return idx >= 0 ? idx : originalCorrect;
}

function getCurrentQuestion(
  state: GameState,
  plan: RoundPlan,
): Question | null {
  const list = questionsForRound(plan, state.currentRound);
  return list[state.questionIndex] ?? null;
}

function toPublic(q: Question): { pub: QuestionPublic; answerMap: number[] } {
  // Shuffle answer order so correct isn't always index 0.
  const indices = q.answers.map((_, i) => i);
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }
  return {
    pub: {
      text: q.text,
      answers: indices.map((i) => q.answers[i]),
      category: q.category,
      media: q.media ?? null,
    },
    answerMap: indices, // answerMap[displayIndex] = originalIndex
  };
}

// Populates the next question AND opens the buzz window in a single phase.
// The host screen handles "reveal" animation entirely client-side via
// staggered Framer Motion entrances; meanwhile buzzes are immediately valid.
function enterQuestionAndOpen(
  state: GameState,
  plan: RoundPlan,
  questionIndex: number,
): EngineResult {
  const totalRounds = plan.rounds.length;
  const list = questionsForRound(plan, state.currentRound);
  const q = list[questionIndex];
  if (!q) {
    // Fall through to round end if asked for a non-existent question.
    if (state.currentRound >= totalRounds) {
      return maybeEnterTiebreaker(state, plan);
    }
    return {
      state: { ...state, phase: "SCOREBOARD", currentQuestion: undefined },
      clear: ALL_TIMERS,
      schedule: { name: "AUTO_ADVANCE", delayMs: SCOREBOARD_AUTO_ADVANCE_MS, event: "AUTO_ADVANCE" },
    };
  }

  const timers = timersForRound(plan, state.currentRound);
  const isSpeed = state.currentRoundType === "speed";
  const windowMs = isSpeed ? timers.answerMs : timers.buzzOpenMs;
  const timerName = isSpeed ? "R2_WINDOW" : "BUZZ_OPEN_IDLE";
  const timerEvent = timerName;

  const { pub, answerMap } = toPublic(q);

  return {
    state: {
      ...state,
      phase: "BUZZ_OPEN",
      questionIndex,
      currentQuestion: pub,
      answerMap,
      roundTimers: timers,
      buzzedPlayerId: undefined,
      lockedOutPlayerIds: [],
      speedRoundAnswers: undefined,
      lastReveal: undefined,
      wrongAnswers: undefined,
      buzzWindowEndsAt: Date.now() + windowMs,
    },
    clear: ALL_TIMERS,
    schedule: { name: timerName, delayMs: windowMs, event: timerEvent },
  };
}

function resolveBuzzAnswer(
  state: GameState,
  plan: RoundPlan,
  playerId: string,
  choice: 0 | 1 | 2 | 3,
): EngineResult {
  const q = getCurrentQuestion(state, plan);
  if (!q) return { state };
  const params = paramsForRoundType(state.currentRoundType);
  if (!params) return { state };
  const correct = (state.answerMap?.[choice] ?? choice) === q.correct;
  const isSteal = state.lockedOutPlayerIds.length > 0;

  const deltas: Record<string, number> = {};
  for (const p of state.players) deltas[p.id] = 0;

  if (correct) {
    if (isSteal) {
      const stealReward = Math.round(params.baseline * params.stealMultiplier);
      deltas[playerId] = stealReward;
      // Penalize the original buzzer (the one currently in lockedOutPlayerIds[0]).
      const originalId = state.lockedOutPlayerIds[0];
      if (originalId && originalId !== playerId) {
        deltas[originalId] = -params.originalPenaltyOnSteal;
      }
    } else {
      deltas[playerId] = params.baseline;
    }
    return enterReveal(state, plan, shuffledCorrect(state, q.correct), deltas, {
      buzzedPlayerId: playerId,
      buzzedAnswer: choice,
      buzzedCorrect: true,
    });
  }

  // Wrong answer.
  if (isSteal) {
    // Steal wrong: penalize the stealer, allow further steal attempts.
    const players = state.players.map((p) =>
      p.id === playerId ? { ...p, score: p.score - params.stealWrongPenalty } : p,
    );
    const wrongAnswers = [...(state.wrongAnswers ?? []), choice];
    return openSteal({ ...state, players, wrongAnswers }, plan);
  }
  // Original buzzer wrong: open steal window for everyone else.
  const wrongAnswers = [...(state.wrongAnswers ?? []), choice];
  return openSteal({ ...state, wrongAnswers }, plan);
}

function openSteal(state: GameState, plan: RoundPlan): EngineResult {
  // Lock out the player who just buzzed (or who was holding the lock on timeout).
  const originalId = state.buzzedPlayerId ?? state.lockedOutPlayerIds[0];
  const lockedOut = originalId
    ? Array.from(new Set([...state.lockedOutPlayerIds, originalId]))
    : state.lockedOutPlayerIds;

  // If all players are now locked out, no one can steal — go to reveal.
  const allLockedOut = state.players.every((p) => lockedOut.includes(p.id));
  if (allLockedOut) {
    const deltas: Record<string, number> = {};
    for (const p of state.players) deltas[p.id] = 0;
    return enterReveal(state, plan, shuffledCorrect(state, getCurrentQuestion(state, plan)?.correct ?? 0), deltas, {
      buzzedPlayerId: originalId,
      buzzedAnswer: undefined,
      buzzedCorrect: false,
    });
  }

  const buzzOpenMs = state.roundTimers?.buzzOpenMs ?? BUZZ_OPEN_IDLE_MS;
  return {
    state: {
      ...state,
      phase: "BUZZ_OPEN",
      buzzedPlayerId: undefined,
      lockedOutPlayerIds: lockedOut,
      buzzWindowEndsAt: Date.now() + buzzOpenMs,
    },
    clear: ["BUZZ_ANSWER_WINDOW"],
    schedule: {
      name: "BUZZ_OPEN_IDLE",
      delayMs: buzzOpenMs,
      event: "BUZZ_OPEN_IDLE",
    },
  };
}

function resolveSpeedRound(state: GameState, plan: RoundPlan): EngineResult {
  const q = getCurrentQuestion(state, plan);
  if (!q) return { state };
  const windowMs = currentTimers(state, plan).answerMs;
  const startedAt = (state.buzzWindowEndsAt ?? Date.now()) - windowMs;
  const deltas: Record<string, number> = {};
  for (const p of state.players) {
    const ans = state.speedRoundAnswers?.[p.id];
    if (!ans) {
      deltas[p.id] = 0;
      continue;
    }
    const elapsed = ans.timestamp - startedAt;
    deltas[p.id] = computeR2Score((state.answerMap?.[ans.choice] ?? ans.choice) === q.correct, elapsed, windowMs);
  }
  return enterReveal(state, plan, shuffledCorrect(state, q.correct), deltas);
}

function resolveFinalAnswer(state: GameState, plan: RoundPlan): EngineResult {
  const q = getCurrentQuestion(state, plan);
  if (!q) return { state };
  const deltas: Record<string, number> = {};
  for (const p of state.players) {
    const ans = state.speedRoundAnswers?.[p.id];
    const wager = state.wagers?.[p.id] ?? 0;
    if (!ans) {
      deltas[p.id] = -wager; // no answer = treat as wrong
      continue;
    }
    deltas[p.id] = (state.answerMap?.[ans.choice] ?? ans.choice) === q.correct ? wager : -wager;
  }
  return enterReveal(state, plan, shuffledCorrect(state, q.correct), deltas);
}

function enterReveal(
  state: GameState,
  plan: RoundPlan,
  correctIndex: number | null,
  deltas: Record<string, number> | null,
  extra?: Partial<RevealResult>,
): EngineResult {
  const safeDeltas: Record<string, number> = deltas ?? {};
  // Always resolve the correct answer so the reveal screen can highlight it.
  const resolvedCorrect = correctIndex ?? shuffledCorrect(state, getCurrentQuestion(state, plan)?.correct ?? -1);
  // Apply deltas to player scores. Wager round clamps at 0 (no negative scores).
  const isWager = state.currentRoundType === "wager";
  const players: Player[] = state.players.map((p) => {
    const d = safeDeltas[p.id] ?? 0;
    let next = p.score + d;
    if (isWager && next < 0) next = 0;
    return { ...p, score: next };
  });
  const reveal: RevealResult = {
    correctIndex: resolvedCorrect,
    scoreDeltas: safeDeltas,
    ...extra,
  };
  return {
    state: {
      ...state,
      phase: "REVEAL",
      players,
      lastReveal: reveal,
      buzzedPlayerId: extra?.buzzedPlayerId ?? state.buzzedPlayerId,
    },
    clear: ALL_TIMERS,
    schedule: { name: "AUTO_ADVANCE", delayMs: REVEAL_AUTO_ADVANCE_MS, event: "AUTO_ADVANCE" },
  };
}

function enterFinalQuestion(state: GameState): EngineResult {
  const answerMs = state.roundTimers?.answerMs ?? FINAL_ANSWER_WINDOW_MS;
  return {
    state: {
      ...state,
      phase: "ANSWER_LOCK",
      speedRoundAnswers: {},
      buzzWindowEndsAt: Date.now() + answerMs,
    },
    clear: ALL_TIMERS,
    schedule: {
      name: "FINAL_ANSWER_WINDOW",
      delayMs: answerMs,
      event: "FINAL_ANSWER_WINDOW",
    },
  };
}

// FINAL_WAGER entry. Used both for entering a wager round and for per-question
// wagers inside it. Each wager question gets a fresh wager round.
export function enterFinalWager(
  state: GameState,
  plan: RoundPlan,
  index: number = 0,
): EngineResult {
  const list = questionsForRound(plan, state.currentRound);
  const q = list[index];
  if (!q) {
    return { state: { ...state, phase: "WINNER" }, clear: ALL_TIMERS };
  }
  // Add 50 points to players below 100, ensuring a minimum of 50.
  const players = state.players.map((p) =>
    p.score < 100 ? { ...p, score: Math.max(50, p.score + 50) } : p,
  );
  const timers = timersForRound(plan, state.currentRound);
  const { pub: finalPub, answerMap: finalAnswerMap } = toPublic(q);
  return {
    state: {
      ...state,
      players,
      phase: "FINAL_WAGER",
      questionIndex: index,
      currentQuestion: finalPub,
      answerMap: finalAnswerMap,
      roundTimers: timers,
      wagers: {},
      speedRoundAnswers: {},
      lockedOutPlayerIds: [],
      buzzedPlayerId: undefined,
      buzzWindowEndsAt: Date.now() + timers.wagerMs,
      lastReveal: undefined,
    },
    clear: ALL_TIMERS,
    schedule: {
      name: "FINAL_WAGER_WINDOW",
      delayMs: timers.wagerMs,
      event: "FINAL_WAGER_WINDOW",
    },
  };
}

function autoCompleteFinalWagers(state: GameState): EngineResult {
  const wagers = { ...(state.wagers ?? {}) };
  for (const p of state.players) {
    if (wagers[p.id] == null) wagers[p.id] = Math.floor(p.score * 0.2);
  }
  return enterFinalQuestion({ ...state, wagers });
}

// === Tiebreaker logic ======================================================

function maybeEnterTiebreaker(state: GameState, plan: RoundPlan): EngineResult {
  if (!plan.tiebreaker) {
    return { state: { ...state, phase: "WINNER" }, clear: ALL_TIMERS };
  }
  const sorted = [...state.players].sort((a, b) => b.score - a.score);
  const topScore = sorted[0]?.score ?? 0;
  const tied = sorted.filter((p) => p.score === topScore);
  if (tied.length < 2) {
    return { state: { ...state, phase: "WINNER" }, clear: ALL_TIMERS };
  }
  // Enter tiebreaker scoreboard (5s), then announce, then question.
  return {
    state: {
      ...state,
      phase: "TIEBREAKER_SCOREBOARD",
      tiebreakerPlayerIds: tied.map((p) => p.id),
      currentQuestion: undefined,
    },
    clear: ALL_TIMERS,
    schedule: { name: "TIEBREAKER_SCOREBOARD", delayMs: TIEBREAKER_SCOREBOARD_MS, event: "TIEBREAKER_SCOREBOARD" },
  };
}

function enterTiebreakerQuestion(state: GameState, plan: RoundPlan): EngineResult {
  const q = plan.tiebreaker;
  if (!q) return { state: { ...state, phase: "WINNER" }, clear: ALL_TIMERS };
  const { pub, answerMap } = toPublic(q);
  return {
    state: {
      ...state,
      phase: "TIEBREAKER_QUESTION",
      currentQuestion: pub,
      answerMap,
      speedRoundAnswers: {},
      buzzWindowEndsAt: Date.now() + TIEBREAKER_WINDOW_MS,
    },
    clear: ALL_TIMERS,
    schedule: { name: "TIEBREAKER_WINDOW", delayMs: TIEBREAKER_WINDOW_MS, event: "TIEBREAKER_WINDOW" },
  };
}

function resolveTiebreaker(state: GameState, plan: RoundPlan): EngineResult {
  const q = plan.tiebreaker;
  if (!q) return { state: { ...state, phase: "WINNER" }, clear: ALL_TIMERS };
  const tiedIds = state.tiebreakerPlayerIds ?? [];
  const startedAt = (state.buzzWindowEndsAt ?? Date.now()) - TIEBREAKER_WINDOW_MS;
  const deltas: Record<string, number> = {};
  for (const p of state.players) deltas[p.id] = 0;
  for (const id of tiedIds) {
    const ans = state.speedRoundAnswers?.[id];
    if (!ans) continue;
    const elapsed = ans.timestamp - startedAt;
    deltas[id] = computeR2Score((state.answerMap?.[ans.choice] ?? ans.choice) === q.correct, elapsed, TIEBREAKER_WINDOW_MS);
  }
  // Apply deltas.
  const players = state.players.map((p) => ({ ...p, score: p.score + (deltas[p.id] ?? 0) }));
  const correctIndex = state.answerMap ? state.answerMap.indexOf(q.correct) : q.correct;
  return {
    state: {
      ...state,
      phase: "TIEBREAKER_REVEAL",
      players,
      lastReveal: { correctIndex: correctIndex >= 0 ? correctIndex : q.correct, scoreDeltas: deltas },
      speedRoundAnswers: state.speedRoundAnswers,
    },
    clear: ALL_TIMERS,
    schedule: { name: "AUTO_ADVANCE", delayMs: REVEAL_AUTO_ADVANCE_MS, event: "AUTO_ADVANCE" },
  };
}
