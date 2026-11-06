import type { Pack, RoundPlan } from "@shared/pack-types";

export class PackRegistry {
  private packs = new Map<string, Pack>();

  register(id: string, pack: Pack): void {
    this.packs.set(id, pack);
  }

  registerAll(map: Map<string, Pack>): void {
    for (const [id, p] of map.entries()) this.packs.set(id, p);
  }

  getPack(id: string): Pack | undefined {
    return this.packs.get(id);
  }

  listPacks(): { id: string; name: string; description: string; questionCount: number }[] {
    return Array.from(this.packs.entries()).map(([id, p]) => ({
      id,
      name: p.name,
      description: p.description,
      questionCount: p.rounds.reduce((sum, r) => sum + r.questions.length, 0),
    }));
  }

  // Builds the ordered round plan for a pack. Rounds are already explicit in
  // the pack JSON (title + type + questions), so this is a straight copy plus
  // the optional tiebreaker. Correct indices stay intact (server-side only).
  buildRounds(id: string): RoundPlan | null {
    const pack = this.packs.get(id);
    if (!pack) return null;
    return {
      rounds: pack.rounds.map((r) => ({ ...r, questions: [...r.questions] })),
      tiebreaker: pack.tiebreaker,
    };
  }
}

export const packRegistry = new PackRegistry();
