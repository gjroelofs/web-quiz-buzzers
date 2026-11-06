import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { buzzManager } from "@client/hid/buzz-manager";
import { useBuzzManagerStatus } from "@client/hooks/use-buzz-events";
import { gameSession } from "@client/state/game-session";
import type { GameState, Player } from "@shared/game-state";
import type { ControllerSlot } from "@client/hid/buzz-types";
import { CONTROLLERS_PER_DONGLE } from "@shared/buzz-constants";
import { BuzzPadSlot } from "../components/buzz-pad-slot";
import { QrCode } from "../components/qr-code";
import { PackPicker } from "../components/pack-picker";
import { AnimatedBg, MagneticButton, SplitText } from "@client/anim";

interface PackInfo {
  id: string;
  name: string;
  description: string;
  questionCount: number;
}

interface ServerInfo {
  lanIps: string[];
  packs: PackInfo[];
}

interface Props {
  state: GameState;
  serverInfo: ServerInfo | null;
}

type NamingKey = string;
const keyOf = (d: number, c: number): NamingKey => `${d}:${c}`;

export function LobbyScreen({ state, serverInfo }: Props) {
  const { dongleCount, manager } = useBuzzManagerStatus();
  const [namingSlots, setNamingSlots] = useState<Set<NamingKey>>(new Set());
  const [confirmLeaveSlots, setConfirmLeaveSlots] = useState<Set<NamingKey>>(new Set());
  const [selectedPack, setSelectedPack] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedPack && serverInfo && serverInfo.packs.length > 0) {
      setSelectedPack(serverInfo.packs[0].id);
    }
  }, [serverInfo, selectedPack]);

  useEffect(() => {
    return buzzManager.on((p, kind) => {
      if (kind !== "press") return;
      if (p.buttonIndex !== 0) return;
      if (state.phase !== "LOBBY") return;
      const slotKey = keyOf(p.dongleId, p.controllerIndex);

      // Check if this slot is already claimed by a player
      const player = state.players.find(
        (pl) =>
          pl.buzzSlot?.dongleId === p.dongleId &&
          pl.buzzSlot?.controllerIndex === p.controllerIndex,
      );

      if (player) {
        // Claimed slot: double-press to leave
        setConfirmLeaveSlots((prev) => {
          if (prev.has(slotKey)) {
            // Second press — remove the player
            gameSession.send({
              type: "LEAVE",
              payload: { buzzPlayerId: player.id },
            });
            const next = new Set(prev);
            next.delete(slotKey);
            return next;
          }
          // First press — enter confirm state, auto-clear after 3s
          const next = new Set(prev);
          next.add(slotKey);
          setTimeout(() => {
            setConfirmLeaveSlots((cur) => {
              if (!cur.has(slotKey)) return cur;
              const n = new Set(cur);
              n.delete(slotKey);
              return n;
            });
          }, 3000);
          return next;
        });
        return;
      }

      // Unclaimed slot: enter naming mode
      setNamingSlots((prev) => {
        if (prev.has(slotKey)) return prev;
        const next = new Set(prev);
        next.add(slotKey);
        return next;
      });
    });
  }, [state.players, state.phase]);

  const onSubmitName = (dongleId: number, controllerIndex: ControllerSlot, name: string) => {
    gameSession.send({
      type: "JOIN_ROOM",
      payload: {
        roomCode: state.roomCode,
        playerName: name,
        deviceType: "buzz",
        buzzSlot: { dongleId, controllerIndex },
      },
    });
    setNamingSlots((prev) => {
      const next = new Set(prev);
      next.delete(keyOf(dongleId, controllerIndex));
      return next;
    });
  };

  const onCancelName = (dongleId: number, controllerIndex: ControllerSlot) => {
    setNamingSlots((prev) => {
      const next = new Set(prev);
      next.delete(keyOf(dongleId, controllerIndex));
      return next;
    });
  };

  const phonePlayers = state.players.filter((p) => p.deviceType === "phone");
  const buzzPlayers = state.players.filter((p) => p.deviceType === "buzz");

  // Host selection for the join URL / QR code. The server may report several
  // LAN IPs (real NIC + virtual adapters like VirtualBox/WSL/Docker), so let
  // the host pick which one phones should use, with a manual override.
  const portSuffix = location.port ? `:${location.port}` : "";
  const detectedHosts = serverInfo?.lanIps ?? [];
  // Options: each detected IP, plus the page's own hostname as a fallback.
  const hostOptions = Array.from(
    new Set([...detectedHosts, location.hostname].filter(Boolean)),
  );
  const [selectedHost, setSelectedHost] = useState<string | null>(null);
  const [manualMode, setManualMode] = useState(false);
  const [manualHost, setManualHost] = useState("");

  // Default the selection to the first detected LAN IP once server info loads.
  useEffect(() => {
    if (selectedHost === null && !manualMode && hostOptions.length > 0) {
      setSelectedHost(hostOptions[0]);
    }
  }, [hostOptions, selectedHost, manualMode]);

  // The chosen host may already include a :port (manual entry); if so, don't
  // append the page port again.
  const effectiveHost = manualMode ? manualHost.trim() : selectedHost ?? location.host;
  const hostHasPort = /:\d+$/.test(effectiveHost);
  const hostWithPort = effectiveHost
    ? hostHasPort
      ? effectiveHost
      : `${effectiveHost}${portSuffix}`
    : location.host;
  const joinUrl = `${location.protocol}//${hostWithPort}/play?room=${state.roomCode}`;

  const canStart = state.players.length >= 1 && selectedPack !== null && namingSlots.size === 0;

  return (
    <div className="min-h-screen text-cyan-100 p-6 font-body relative overflow-hidden">
      <AnimatedBg variant="grid" />

      <header className="flex items-baseline gap-6">
        <h1 className="text-6xl md:text-7xl font-display text-neon-pink tracking-widest animate-neon-flicker">
          <SplitText text="BUZZ QUIZ" stagger={0.05} duration={0.7} />
        </h1>
        <motion.div
          initial={{ y: -20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ duration: 0.6, delay: 0.4 }}
          className="ml-auto text-right"
        >
          <p className="text-xs opacity-60 uppercase">Room</p>
          <p className="text-5xl font-display text-neon-gold tracking-[0.4em] text-glow-gold">
            {state.roomCode}
          </p>
        </motion.div>
      </header>

      <main className="mt-8 grid lg:grid-cols-[4fr_1fr] gap-6">
        <section>
          <h2 className="text-2xl uppercase tracking-widest text-neon-gold text-glow-gold-subtle font-display mb-2">
            Buzz Players ({buzzPlayers.length}/{dongleCount * CONTROLLERS_PER_DONGLE})
          </h2>
          {dongleCount === 0 && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="border-2 border-cyan-800/60 p-4 rounded bg-neon-dark/40"
            >
              <p className="opacity-60">
                No dongles attached. Phone players can still join via QR.
              </p>
            </motion.div>
          )}
          {manager.dongles.map((d, di) => (
            <motion.div
              key={d.dongleId}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.1 * di }}
              className="mb-4"
            >
              <p className="text-sm opacity-60 mb-2 font-display tracking-widest">
                Dongle #{di + 1}
              </p>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {Array.from({ length: CONTROLLERS_PER_DONGLE }, (_, ci) => {
                  const slotKey = keyOf(d.dongleId, ci);
                  const player =
                    state.players.find(
                      (p) =>
                        p.buzzSlot?.dongleId === d.dongleId &&
                        p.buzzSlot?.controllerIndex === ci,
                    ) ?? null;
                  return (
                    <BuzzPadSlot
                      key={ci}
                      dongle={d}
                      controllerIndex={ci as ControllerSlot}
                      player={player}
                      isNaming={namingSlots.has(slotKey)}
                      confirmingLeave={confirmLeaveSlots.has(slotKey)}
                      onSubmitName={(name) =>
                        onSubmitName(d.dongleId, ci as ControllerSlot, name)
                      }
                      onCancelName={() => onCancelName(d.dongleId, ci as ControllerSlot)}
                    />
                  );
                })}
              </div>
            </motion.div>
          ))}

          {buzzManager.isSupported() && (
            <button
              type="button"
              onClick={() => buzzManager.requestDongle()}
              className="mt-2 px-4 py-2 text-base font-display uppercase tracking-widest border border-neon-cyan text-neon-cyan rounded hover:bg-neon-cyan/10 transition-colors"
            >
              + Connect More Buzz Controllers
            </button>
          )}

          <h2 className="text-2xl uppercase tracking-widest text-neon-gold text-glow-gold-subtle font-display mt-12 mb-2">
            Phone Players ({phonePlayers.length})
          </h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {phonePlayers.length === 0 && (
              <div className="col-span-full">
                <p className="mt-2 px-4 py-2 text-xl font-display uppercase tracking-widest opacity-60 border border-dashed border-cyan-700 rounded inline-block">Scan <span className="text-red-400 font-bold">QR</span> to Join</p>
              </div>
            )}
            {phonePlayers.map((p) => (
              <PhonePlayerRow key={p.id} player={p} />
            ))}
          </div>
        </section>

        <aside className="space-y-6 flex flex-col items-center">
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.6, delay: 0.3, ease: "backOut" }}
            className="flex flex-col items-center"
          >
            <p className="text-sm uppercase opacity-60 mb-2 tracking-widest font-display">
              Scan to join
            </p>
            <motion.div
              animate={{ boxShadow: [
                "0 0 0 0 rgba(255,0,110,0.0)",
                "0 0 24px 4px rgba(255,0,110,0.45)",
              ] }}
              transition={{ duration: 4, repeat: Infinity, repeatType: "reverse", ease: "easeInOut" }}
              className="inline-flex rounded leading-none"
            >
              <QrCode url={joinUrl} />
            </motion.div>
            <p className="text-sm opacity-50 mt-2 break-all">{joinUrl}</p>

            {/* Host selector: pick which detected LAN IP phones should use,
                or enter one manually. */}
            <div className="mt-3 w-full max-w-[260px] space-y-2">
              <label className="block text-[10px] uppercase tracking-widest opacity-50 font-display">
                Host address
              </label>
              <select
                value={manualMode ? "__manual__" : selectedHost ?? ""}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "__manual__") {
                    setManualMode(true);
                    if (!manualHost) setManualHost(selectedHost ?? "");
                  } else {
                    setManualMode(false);
                    setSelectedHost(v);
                  }
                }}
                className="w-full px-2 py-1.5 bg-neon-dark/60 border border-cyan-700 rounded text-cyan-100 text-sm font-mono focus:outline-none focus:border-neon-cyan"
              >
                {hostOptions.map((h) => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
                <option value="__manual__">Manual…</option>
              </select>
              {manualMode && (
                <input
                  type="text"
                  value={manualHost}
                  onChange={(e) => setManualHost(e.target.value)}
                  placeholder="192.168.1.42 or host:port"
                  autoFocus
                  className="w-full px-2 py-1.5 bg-neon-dark/60 border border-neon-pink rounded text-cyan-100 text-sm font-mono focus:outline-none focus:border-neon-pink"
                />
              )}
            </div>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.5, delay: 0.5 }}
            className="w-full"
          >
            <PackPicker
              packs={serverInfo?.packs ?? []}
              selected={selectedPack}
              onChange={setSelectedPack}
            />
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.7 }}
            className="relative w-full"
          >
            {canStart && (
              <span className="absolute -inset-1 rounded animate-pulse-ring border-2 border-neon-pink pointer-events-none" />
            )}
            <MagneticButton
              type="button"
              disabled={!canStart}
              strength={0.4}
              onClick={() =>
                selectedPack &&
                gameSession.send({ type: "START_GAME", payload: { packId: selectedPack } })
              }
              className={`relative w-full px-6 py-5 ${
                canStart
                  ? "bg-neon-pink text-black shadow-neon"
                  : "bg-gray-700 text-gray-400"
              } font-display uppercase tracking-[0.3em] rounded text-2xl overflow-hidden`}
            >
              <span className="relative z-10">Start Game</span>
              {canStart && <span className="scan-sweep-bar animate-scan-sweep" />}
            </MagneticButton>
          </motion.div>
        </aside>
      </main>
    </div>
  );
}

function PhonePlayerRow({ player }: { player: Player }) {
  return (
    <motion.div
      layout
      initial={{ opacity: 0, scale: 0.85 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0 }}
      transition={{ type: "spring", stiffness: 240, damping: 18 }}
      className="relative border-2 border-neon-cyan bg-cyan-950/40 shadow-neon-cyan rounded p-0 overflow-hidden flex"
    >
      <div className="flex-1 min-w-0 p-3">
        <div className="flex items-center gap-2 mb-2">
          <span
            className={`inline-block w-3 h-3 rounded-full ${
              player.connected ? "bg-neon-green animate-pulse" : "bg-gray-500"
            }`}
          />
          <span className="font-display text-lg tracking-wider">📱</span>
        </div>
        <p className="text-2xl font-display tracking-wider text-cyan-100 truncate">
          {player.name}
        </p>
      </div>
      <button
        type="button"
        onClick={() => gameSession.send({ type: "KICK_PLAYER", payload: { targetPlayerId: player.id } })}
        className="w-10 flex items-center justify-center bg-red-900/40 hover:bg-red-700/60 text-red-400 hover:text-red-100 text-sm font-display shrink-0"
        title="Kick player"
      >
        ✕
      </button>
    </motion.div>
  );
}
