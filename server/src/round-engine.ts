// Round state-transition engine. Called from Room in response to player
// actions (BUZZ, ANSWER, WAGER, NEXT_QUESTION) and timer events.
//
// Each function takes the current GameState + room-private context (the
// pack's RoundQuestions) and returns either:
//   - { state, schedule?: { name, delayMs }, clear?: string[] }
// The Room is responsible for actually scheduling the timer.

import type {
  GameState,
  Player,
  QuestionPublic,
  RevealResult,
  RoundIndex,
  SpeedRoundAnswer,
} from "@shared/game-state";
import type { Question, RoundQuestions } from "@shared/pack-types";
import {
  BUZZ_ANSWER_WINDOW_MS,
  BUZZ_OPEN_IDLE_MS,
  FINAL_ANSWER_WINDOW_MS,
  FINAL_WAGER_WINDOW_MS,
  R2_WINDOW_MS,
  REVEAL_AUTO_ADVANCE_MS,
  ROUND_INTRO_AUTO_ADVANCE_MS,
  SCOREBOARD_AUTO_ADVANCE_MS,
  STEAL_ANSWER_WINDOW_MS,
  TIEBREAKER_ANNOUNCE_MS,
  TIEBREAKER_SCOREBOARD_MS,
  TIEBREAKER_WINDOW_MS,
  computeR2Score,
  paramsForRound,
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

// === public API ============================================================

// Begins the next question of the current round, OR rolls into the next round.
// Called when host clicks NEXT_QUESTION from REVEAL/SCOREBOARD/ROUND_INTRO,
// and internally on START_GAME.
export function advanceFromIntroOrReveal(
  state: GameState,
  rounds: RoundQuestions,
): EngineResult {
  // ROUND_INTRO → first question of round (skip the old QUESTION_REVEAL gate;
  // BUZZ_OPEN now carries both the question reveal animation and the buzz race).
  if (state.phase === "ROUND_INTRO") {
    return enterQuestionAndOpen(state, rounds, /* questionIndex */ 0);
  }
  // SCOREBOARD → next round intro
  if (state.phase === "SCOREBOARD") {
    let nextRound = (state.currentRound + 1) as RoundIndex;
    // Skip rounds with no questions.
    while (nextRound <= 4 && listForRound(rounds, nextRound).length === 0) {
      nextRound = (nextRound + 1) as RoundIndex;
    }
    if (nextRound > 4) {
      return maybeEnterTiebreaker(state, rounds);
    }
    // Round 4 (final) enters via FINAL_WAGER, not ROUND_INTRO.
    if (nextRound === 4) {
      return enterFinalWager({ ...state, currentRound: 4 }, rounds);
    }
    return {
      state: {
        ...state,
        phase: "ROUND_INTRO",
        currentRound: nextRound,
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
    const list = listForRound(rounds, state.currentRound);
    if (nextIndex < list.length) {
      // Final round: each question gets its own wager phase, not BUZZ_OPEN.
      if (state.currentRound === 4) {
        return enterFinalWager(state, rounds, nextIndex);
      }
      return enterQuestionAndOpen(state, rounds, nextIndex);
    }
    // End of this round. Final → WINNER. Otherwise → SCOREBOARD.
    if (state.currentRound === 4) {
      return maybeEnterTiebreaker(state, rounds);
    }
    return {
      state: { ...state, phase: "SCOREBOARD", currentQuestion: undefined },
      clear: ALL_TIMERS,
      schedule: { name: "AUTO_ADVANCE", delayMs: SCOREBOARD_AUTO_ADVANCE_MS, event: "AUTO_ADVANCE" },
    };
  }
  // From BUZZ_OPEN with no buzzes, host can force a reveal → no scoring.
  if (state.phase === "BUZZ_OPEN") {
    return enterReveal(state, rounds, null, null);
  }
  // From ANSWER_LOCK, host can skip → reveal with no scoring.
  if (state.phase === "ANSWER_LOCK") {
    return enterReveal(state, rounds, null, null);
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
    return enterTiebreakerQuestion(state, rounds);
  }
  // Tiebreaker question → resolve (host skip).
  if (state.phase === "TIEBREAKER_QUESTION") {
    return resolveTiebreaker(state, rounds);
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

// Player action: BUZZ. Only valid in BUZZ_OPEN for R1/R3 (rounds with
// classic-mechanic). For R2, BUZZ is ignored (speed round uses ANSWER).
export function handleBuzz(state: GameState, playerId: string): EngineResult {
  if (state.phase !== "BUZZ_OPEN") return { state };
  if (state.currentRound === 2 || state.currentRound === 4) return { state };
  if (!state.players.some((p) => p.id === playerId)) return { state };
  if (state.lockedOutPlayerIds.includes(playerId)) return { state };
  if (state.buzzedPlayerId) return { state };
  // First valid buzz wins. Lock the question to this player; start answer timer.
  const isSteal = state.lockedOutPlayerIds.length > 0;
  const windowMs = isSteal ? STEAL_ANSWER_WINDOW_MS : BUZZ_ANSWER_WINDOW_MS;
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

// Player action: ANSWER. Behavior depends on phase + round.
export function handleAnswer(
  state: GameState,
  rounds: RoundQuestions,
  playerId: string,
  choice: 0 | 1 | 2 | 3,
): EngineResult {
  // Reject choices beyond the current question's answer count.
  if (state.currentQuestion && choice >= state.currentQuestion.answers.length) {
    return { state };
  }
  // R1/R3 ANSWER_LOCK: only the buzzer can answer.
  if (state.phase === "ANSWER_LOCK" && (state.currentRound === 1 || state.currentRound === 3)) {
    if (state.buzzedPlayerId !== playerId) return { state };
    return resolveBuzzAnswer(state, rounds, playerId, choice);
  }
  // R2 BUZZ_OPEN: anyone can answer at most once.
  if (state.phase === "BUZZ_OPEN" && state.currentRound === 2) {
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
        rounds,
      );
    }
    return { state: { ...state, speedRoundAnswers: next } };
  }
  // Final ANSWER_LOCK: collect from each player.
  if (state.phase === "ANSWER_LOCK" && state.currentRound === 4) {
    const prior = state.speedRoundAnswers?.[playerId];
    if (prior) return { state };
    const ts = Date.now();
    const next: Record<string, SpeedRoundAnswer> = {
      ...(state.speedRoundAnswers ?? {}),
      [playerId]: { choice, timestamp: ts },
    };
    const allAnswered = state.players.every((p) => next[p.id] != null);
    if (allAnswered) {
      return resolveFinalAnswer({ ...state, speedRoundAnswers: next }, rounds);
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
      return resolveTiebreaker({ ...state, speedRoundAnswers: next }, rounds);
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
  rounds: RoundQuestions,
  event: TimerEvent,
): EngineResult {
  switch (event) {
    case "BUZZ_OPEN_IDLE":
      // No one buzzed in time → reveal with no scoring.
      if (state.phase !== "BUZZ_OPEN") return { state };
      return enterReveal(state, rounds, null, null);
    case "BUZZ_ANSWER_WINDOW":
      // Buzzer didn't answer in time → counts as wrong (can be stolen).
      if (state.phase !== "ANSWER_LOCK") return { state };
      if (state.currentRound !== 1 && state.currentRound !== 3) return { state };
      return openSteal(state, rounds);
    case "STEAL_ANSWER_WINDOW":
      // Stealer didn't answer in time → treat as wrong, allow further steals.
      if (state.phase !== "ANSWER_LOCK") return { state };
      return openSteal(state, rounds);
    case "R2_WINDOW":
      // Speed round window over → score whoever answered.
      if (state.phase !== "BUZZ_OPEN" || state.currentRound !== 2) return { state };
      return resolveSpeedRound(state, rounds);
    case "FINAL_WAGER_WINDOW":
      // Auto-zero any wagers not submitted, then proceed.
      if (state.phase !== "FINAL_WAGER") return { state };
      return autoCompleteFinalWagers(state);
    case "FINAL_ANSWER_WINDOW":
      // Auto-resolve final answers (any non-answers counted as 'no answer' → wrong).
      if (state.phase !== "ANSWER_LOCK" || state.currentRound !== 4) return { state };
      return resolveFinalAnswer(state, rounds);
    case "AUTO_ADVANCE":
      // Auto-advance from ROUND_INTRO, REVEAL, or SCOREBOARD.
      if (state.phase === "ROUND_INTRO" || state.phase === "REVEAL" || state.phase === "SCOREBOARD") {
        if (state.phase === "SCOREBOARD" && state.currentRound === 3) {
          return enterFinalWager(state, rounds);
        }
        return advanceFromIntroOrReveal(state, rounds);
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
      return enterTiebreakerQuestion(state, rounds);
    case "TIEBREAKER_WINDOW":
      if (state.phase !== "TIEBREAKER_QUESTION") return { state };
      return resolveTiebreaker(state, rounds);
  }
}

// === internal helpers ======================================================

function listForRound(rounds: RoundQuestions, round: RoundIndex): Question[] {
  if (round === 1) return rounds.r1;
  if (round === 2) return rounds.r2;
  if (round === 3) return rounds.r3;
  return rounds.final;
}

// Returns the display index of the correct answer given the shuffle map.
function shuffledCorrect(state: GameState, originalCorrect: number): number {
  if (!state.answerMap) return originalCorrect;
  const idx = state.answerMap.indexOf(originalCorrect);
  return idx >= 0 ? idx : originalCorrect;
}

function getCurrentQuestion(
  state: GameState,
  rounds: RoundQuestions,
): Question | null {
  const list = listForRound(rounds, state.currentRound);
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
  rounds: RoundQuestions,
  questionIndex: number,
): EngineResult {
  const list = listForRound(rounds, state.currentRound);
  const q = list[questionIndex];
  if (!q) {
    // Fall through to round end if asked for a non-existent question.
    if (state.currentRound === 4) {
      return maybeEnterTiebreaker(state, rounds);
    }
    return {
      state: { ...state, phase: "SCOREBOARD", currentQuestion: undefined },
      clear: ALL_TIMERS,
      schedule: { name: "AUTO_ADVANCE", delayMs: SCOREBOARD_AUTO_ADVANCE_MS, event: "AUTO_ADVANCE" },
    };
  }

  const isSpeed = state.currentRound === 2;
  const windowMs = isSpeed ? R2_WINDOW_MS : BUZZ_OPEN_IDLE_MS;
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
  rounds: RoundQuestions,
  playerId: string,
  choice: 0 | 1 | 2 | 3,
): EngineResult {
  const q = getCurrentQuestion(state, rounds);
  if (!q) return { state };
  const params = paramsForRound(state.currentRound);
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
    return enterReveal(state, rounds, shuffledCorrect(state, q.correct), deltas, {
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
    return openSteal({ ...state, players, wrongAnswers }, rounds);
  }
  // Original buzzer wrong: open steal window for everyone else.
  const wrongAnswers = [...(state.wrongAnswers ?? []), choice];
  return openSteal({ ...state, wrongAnswers }, rounds);
}

function openSteal(state: GameState, rounds: RoundQuestions): EngineResult {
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
    return enterReveal(state, rounds, shuffledCorrect(state, getCurrentQuestion(state, rounds)?.correct ?? 0), deltas, {
      buzzedPlayerId: originalId,
      buzzedAnswer: undefined,
      buzzedCorrect: false,
    });
  }

  return {
    state: {
      ...state,
      phase: "BUZZ_OPEN",
      buzzedPlayerId: undefined,
      lockedOutPlayerIds: lockedOut,
      buzzWindowEndsAt: Date.now() + BUZZ_OPEN_IDLE_MS,
    },
    clear: ["BUZZ_ANSWER_WINDOW"],
    schedule: {
      name: "BUZZ_OPEN_IDLE",
      delayMs: BUZZ_OPEN_IDLE_MS,
      event: "BUZZ_OPEN_IDLE",
    },
  };
}

function resolveSpeedRound(state: GameState, rounds: RoundQuestions): EngineResult {
  const q = getCurrentQuestion(state, rounds);
  if (!q) return { state };
  const startedAt = (state.buzzWindowEndsAt ?? Date.now()) - R2_WINDOW_MS;
  const deltas: Record<string, number> = {};
  for (const p of state.players) {
    const ans = state.speedRoundAnswers?.[p.id];
    if (!ans) {
      deltas[p.id] = 0;
      continue;
    }
    const elapsed = ans.timestamp - startedAt;
    deltas[p.id] = computeR2Score((state.answerMap?.[ans.choice] ?? ans.choice) === q.correct, elapsed);
  }
  return enterReveal(state, rounds, shuffledCorrect(state, q.correct), deltas);
}

function resolveFinalAnswer(state: GameState, rounds: RoundQuestions): EngineResult {
  const q = getCurrentQuestion(state, rounds);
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
  return enterReveal(state, rounds, shuffledCorrect(state, q.correct), deltas);
}

function enterReveal(
  state: GameState,
  rounds: RoundQuestions,
  correctIndex: number | null,
  deltas: Record<string, number> | null,
  extra?: Partial<RevealResult>,
): EngineResult {
  const safeDeltas: Record<string, number> = deltas ?? {};
  // Always resolve the correct answer so the reveal screen can highlight it.
  const resolvedCorrect = correctIndex ?? shuffledCorrect(state, getCurrentQuestion(state, rounds)?.correct ?? -1);
  // Apply deltas to player scores. Final round clamps at 0 (no negative scores).
  const isFinal = state.currentRound === 4;
  const players: Player[] = state.players.map((p) => {
    const d = safeDeltas[p.id] ?? 0;
    let next = p.score + d;
    if (isFinal && next < 0) next = 0;
    return { ...p, score: next };
  });
  const reveal: RevealResult = {
    correctIndex: resolvedCorrect,
    scoreDeltas: safeDeltas,
    ...extra,
  };
  // Resolve current question to see if we should fall through to next phase later.
  void rounds;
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
  return {
    state: {
      ...state,
      phase: "ANSWER_LOCK",
      speedRoundAnswers: {},
      buzzWindowEndsAt: Date.now() + FINAL_ANSWER_WINDOW_MS,
    },
    clear: ALL_TIMERS,
    schedule: {
      name: "FINAL_ANSWER_WINDOW",
      delayMs: FINAL_ANSWER_WINDOW_MS,
      event: "FINAL_ANSWER_WINDOW",
    },
  };
}

// FINAL_WAGER entry. Used for both R3→R4 transition and per-question wagers
// inside R4. Each final question gets a fresh wager round.
export function enterFinalWager(
  state: GameState,
  rounds: RoundQuestions,
  index: number = 0,
): EngineResult {
  const q = rounds.final[index];
  if (!q) {
    return { state: { ...state, phase: "WINNER" }, clear: ALL_TIMERS };
  }
  // Add 50 points to players below 100, ensuring a minimum of 50.
  const players = state.players.map((p) =>
    p.score < 100 ? { ...p, score: Math.max(50, p.score + 50) } : p,
  );
  const { pub: finalPub, answerMap: finalAnswerMap } = toPublic(q);
  return {
    state: {
      ...state,
      players,
      phase: "FINAL_WAGER",
      currentRound: 4,
      questionIndex: index,
      currentQuestion: finalPub,
      answerMap: finalAnswerMap,
      wagers: {},
      speedRoundAnswers: {},
      lockedOutPlayerIds: [],
      buzzedPlayerId: undefined,
      buzzWindowEndsAt: Date.now() + FINAL_WAGER_WINDOW_MS,
      lastReveal: undefined,
    },
    clear: ALL_TIMERS,
    schedule: {
      name: "FINAL_WAGER_WINDOW",
      delayMs: FINAL_WAGER_WINDOW_MS,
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

function maybeEnterTiebreaker(state: GameState, rounds: RoundQuestions): EngineResult {
  if (!rounds.tiebreaker) {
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

function enterTiebreakerQuestion(state: GameState, rounds: RoundQuestions): EngineResult {
  const q = rounds.tiebreaker;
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

function resolveTiebreaker(state: GameState, rounds: RoundQuestions): EngineResult {
  const q = rounds.tiebreaker;
  if (!q) return { state: { ...state, phase: "WINNER" }, clear: ALL_TIMERS };
  const tiedIds = state.tiebreakerPlayerIds ?? [];
  const startedAt = (state.buzzWindowEndsAt ?? Date.now()) - TIEBREAKER_WINDOW_MS;
  const deltas: Record<string, number> = {};
  for (const p of state.players) deltas[p.id] = 0;
  for (const id of tiedIds) {
    const ans = state.speedRoundAnswers?.[id];
    if (!ans) continue;
    const elapsed = ans.timestamp - startedAt;
    deltas[id] = computeR2Score((state.answerMap?.[ans.choice] ?? ans.choice) === q.correct, elapsed);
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
