import type { ServerWebSocket } from "bun";
import type { ServerMessage } from "@shared/messages";
import type { GameState, RoundMeta } from "@shared/game-state";
import type { RoundPlan } from "@shared/pack-types";
import { reduce, initialState, type Action } from "./reducer";
import type { SocketData } from "./socket-data";
import { packRegistry } from "./pack-registry";
import { TimerManager } from "./timer-manager";
import { projectStateForBroadcast } from "./state-projection";
import { ROUND_INTRO_AUTO_ADVANCE_MS, REVEAL_AUTO_ADVANCE_MS, SCOREBOARD_AUTO_ADVANCE_MS } from "@shared/scoring";
import {
  advanceFromIntroOrReveal,
  handleAnswer,
  handleBuzz,
  handleTimerExpired,
  handleWager,
  type EngineResult,
  type TimerEvent,
} from "./round-engine";

// How long a disconnected player remains in the room before being auto-removed.
// Allows tab refresh / phone backgrounding to seamlessly reconnect.
export const RECONNECT_GRACE_MS = 60_000;

export type StartGameError = "NOT_HOST" | "BAD_PHASE" | "PACK_NOT_FOUND";

export class Room {
  state: GameState;
  // Round plan is server-side ONLY (it includes the `correct` index).
  // Public state holds at most a single QuestionPublic projection at a time.
  roundPlan: RoundPlan | null = null;
  private sockets = new Map<string, ServerWebSocket<SocketData>>();
  private disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private kickedUntil = new Map<string, number>(); // playerName → timestamp
  private readonly timers = new TimerManager();
  private pausedGameTimer: { event: TimerEvent; remainingMs: number } | null = null;

  constructor(roomCode: string, hostId: string) {
    this.state = initialState(roomCode, hostId);
  }

  recordKick(playerName: string): void {
    this.kickedUntil.set(playerName.toLowerCase(), Date.now() + 20_000);
  }

  isKickBanned(playerName: string): number {
    const until = this.kickedUntil.get(playerName.toLowerCase());
    if (!until) return 0;
    const remaining = until - Date.now();
    if (remaining <= 0) { this.kickedUntil.delete(playerName.toLowerCase()); return 0; }
    return remaining;
  }

  // Loads + assigns pack questions, then transitions LOBBY → ROUND_INTRO.
  startGame(packId: string, requesterId: string): StartGameError | null {
    if (requesterId !== this.state.hostId) return "NOT_HOST";
    if (this.state.phase !== "LOBBY") return "BAD_PHASE";
    const plan = packRegistry.buildRounds(packId);
    if (!plan || plan.rounds.length === 0) return "PACK_NOT_FOUND";
    this.roundPlan = plan;
    const roundsMeta: RoundMeta[] = plan.rounds.map((r) => ({ title: r.title, type: r.type }));
    this.dispatch({
      type: "START_GAME",
      playerId: requesterId,
      payload: { packId },
    });
    // Seed round metadata + the first round's type into state (the reducer
    // only knows the packId, not the pack's round plan).
    this.state = {
      ...this.state,
      rounds: roundsMeta,
      currentRound: 1,
      currentRoundType: roundsMeta[0].type,
    };
    // Auto-advance from ROUND_INTRO to first question.
    this.timers.schedule("AUTO_ADVANCE", ROUND_INTRO_AUTO_ADVANCE_MS, () =>
      this.fireTimer("AUTO_ADVANCE"),
    );
    this.state = { ...this.state, autoAdvanceAt: Date.now() + ROUND_INTRO_AUTO_ADVANCE_MS };
    this.broadcast();
    return null;
  }

  // Player action: BUZZ. Goes through round engine.
  handleBuzz(playerId: string): void {
    if (!this.roundPlan) return;
    this.applyEngine(handleBuzz(this.state, playerId));
  }

  // Player action: ANSWER.
  handleAnswer(playerId: string, choice: 0 | 1 | 2 | 3): void {
    if (!this.roundPlan) return;
    this.applyEngine(handleAnswer(this.state, this.roundPlan, playerId, choice));
  }

  // Player action: WAGER.
  handleWager(playerId: string, amount: number): void {
    if (!this.roundPlan) return;
    this.applyEngine(handleWager(this.state, playerId, amount));
  }

  // Host action: RESET_GAME. Clears game state back to LOBBY but keeps players
  // (scores zeroed) so a "Play Again" doesn't drop everyone's connection.
  handleResetGame(playerId: string): void {
    if (playerId !== this.state.hostId) return;
    this.timers.clearAll();
    this.roundPlan = null;
    this.state = {
      roomCode: this.state.roomCode,
      hostId: this.state.hostId,
      phase: "LOBBY",
      players: this.state.players.map((p) => ({ ...p, score: 0 })),
      currentRound: 1,
      currentRoundType: "buzz",
      questionIndex: 0,
      lockedOutPlayerIds: [],
    };
    this.broadcast();
  }

  // Host action: TOGGLE_PAUSE. Pauses or resumes all active timers.
  handleTogglePause(playerId: string): void {
    if (playerId !== this.state.hostId) return;
    if (this.state.paused) {
      // Resume: restore game timer if one was paused.
      if (this.pausedGameTimer && this.roundPlan) {
        const { event, remainingMs } = this.pausedGameTimer;
        this.pausedGameTimer = null;
        this.timers.schedule(event, remainingMs, () => this.fireTimer(event));
        this.state = { ...this.state, paused: false, buzzWindowEndsAt: Date.now() + remainingMs };
      } else {
        this.state = { ...this.state, paused: false };
      }
      // Re-schedule auto-advance if applicable.
      let delayMs = 0;
      const phase = this.state.phase;
      if (phase === "ROUND_INTRO") delayMs = ROUND_INTRO_AUTO_ADVANCE_MS;
      else if (phase === "REVEAL") delayMs = REVEAL_AUTO_ADVANCE_MS;
      else if (phase === "SCOREBOARD") delayMs = SCOREBOARD_AUTO_ADVANCE_MS;
      if (delayMs && this.roundPlan) {
        this.timers.schedule("AUTO_ADVANCE", delayMs, () => this.fireTimer("AUTO_ADVANCE"));
        this.state = { ...this.state, autoAdvanceAt: Date.now() + delayMs };
      }
    } else {
      // Pause: save remaining game timer time, clear all timers.
      const remaining = this.state.buzzWindowEndsAt
        ? Math.max(0, this.state.buzzWindowEndsAt - Date.now())
        : 0;
      const activeEvent = this.activeGameTimerEvent();
      if (activeEvent && remaining > 0) {
        this.pausedGameTimer = { event: activeEvent, remainingMs: remaining };
        this.timers.clear(activeEvent);
      }
      this.timers.clear("AUTO_ADVANCE");
      this.state = { ...this.state, paused: true, autoAdvanceAt: undefined };
    }
    this.broadcast();
  }

  private activeGameTimerEvent(): TimerEvent | null {
    const { phase, currentRoundType } = this.state;
    const classic = currentRoundType === "buzz";
    if (phase === "BUZZ_OPEN" && classic) return "BUZZ_OPEN_IDLE";
    if (phase === "BUZZ_OPEN" && currentRoundType === "speed") return "R2_WINDOW";
    if (phase === "ANSWER_LOCK" && classic) {
      return this.state.lockedOutPlayerIds.length > 0 ? "STEAL_ANSWER_WINDOW" : "BUZZ_ANSWER_WINDOW";
    }
    if (phase === "ANSWER_LOCK" && currentRoundType === "wager") return "FINAL_ANSWER_WINDOW";
    if (phase === "FINAL_WAGER") return "FINAL_WAGER_WINDOW";
    return null;
  }

  // Host action: NEXT_QUESTION (advances ROUND_INTRO/REVEAL/SCOREBOARD/BUZZ_OPEN).
  // Round transitions (including entering a wager round) are handled generically
  // by the engine off the round plan + round types.
  handleNextQuestion(playerId: string): void {
    if (playerId !== this.state.hostId) {
      console.log(`[room] handleNextQuestion rejected: playerId=${playerId} !== hostId=${this.state.hostId}`);
      return;
    }
    if (!this.roundPlan) {
      console.log("[room] handleNextQuestion rejected: no roundPlan");
      return;
    }
    this.applyEngine(advanceFromIntroOrReveal(this.state, this.roundPlan));
  }

  attachSocket(playerId: string, ws: ServerWebSocket<SocketData>): void {
    const prev = this.sockets.get(playerId);
    if (prev && prev !== ws) {
      try {
        prev.close(1000, "replaced");
      } catch {
        /* swallow */
      }
    }
    this.sockets.set(playerId, ws);

    const t = this.disconnectTimers.get(playerId);
    if (t) {
      clearTimeout(t);
      this.disconnectTimers.delete(playerId);
    }

    this.state = {
      ...this.state,
      players: this.state.players.map((p) =>
        p.id === playerId ? { ...p, connected: true } : p,
      ),
    };
  }

  detachSocket(ws: ServerWebSocket<SocketData>): void {
    const playerId = ws.data.playerId;
    if (!playerId) return;
    if (this.sockets.get(playerId) !== ws) return;

    this.sockets.delete(playerId);
    this.state = {
      ...this.state,
      players: this.state.players.map((p) =>
        p.id === playerId ? { ...p, connected: false } : p,
      ),
    };

    const t = setTimeout(() => {
      this.disconnectTimers.delete(playerId);
      const player = this.state.players.find((p) => p.id === playerId);
      if (!player || player.connected) return;
      this.dispatch({ type: "LEAVE", playerId, payload: {} } as Action);
    }, RECONNECT_GRACE_MS);
    this.disconnectTimers.set(playerId, t);

    this.broadcast();
  }

  dispatch(action: Action): GameState {
    const prev = this.state;
    this.state = reduce(prev, action);
    if (this.state !== prev) this.broadcast();
    return this.state;
  }

  send(playerId: string, msg: ServerMessage): void {
    const ws = this.sockets.get(playerId);
    if (!ws) return;
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* swallow */
    }
  }

  broadcast(): void {
    // Apply privacy projection so per-player wager amounts / speed-round picks
    // / final-wager question text never reach other clients via STATE_UPDATE.
    const msg: ServerMessage = {
      type: "STATE_UPDATE",
      payload: { state: projectStateForBroadcast(this.state) },
    };
    const json = JSON.stringify(msg);
    for (const ws of this.sockets.values()) {
      try {
        ws.send(json);
      } catch {
        /* swallow */
      }
    }
  }

  hasPlayer(playerId: string): boolean {
    return this.state.players.some((p) => p.id === playerId);
  }

  isEmpty(): boolean {
    return this.state.players.length === 0 && this.sockets.size === 0;
  }

  destroy(): void {
    this.timers.clearAll();
    for (const t of this.disconnectTimers.values()) clearTimeout(t);
    this.disconnectTimers.clear();
    for (const ws of this.sockets.values()) {
      try {
        ws.close(1000, "room destroyed");
      } catch {
        /* swallow */
      }
    }
    this.sockets.clear();
  }

  // Applies an engine result: updates state, schedules / clears timers,
  // broadcasts the new state if it changed.
  private applyEngine(result: EngineResult): void {
    const prev = this.state;
    if (result.clear) {
      for (const name of result.clear) this.timers.clear(name);
    }
    if (result.schedule) {
      const { name, delayMs, event } = result.schedule;
      if (this.state.paused && name !== "AUTO_ADVANCE") {
        // Game is paused — store the timer instead of scheduling it.
        this.pausedGameTimer = { event, remainingMs: delayMs };
      } else if (!(name === "AUTO_ADVANCE" && this.state.paused)) {
        this.timers.schedule(name, delayMs, () => this.fireTimer(event));
        if (name === "AUTO_ADVANCE") {
          result.state = { ...result.state, autoAdvanceAt: Date.now() + delayMs };
        }
      }
    }
    this.state = result.state;
    if (this.state !== prev) this.broadcast();
  }

  private fireTimer(event: TimerEvent): void {
    if (!this.roundPlan) return;
    this.applyEngine(handleTimerExpired(this.state, this.roundPlan, event));
  }
}
