// Tenká náhrada D1 nad node:sqlite s tou istou schémou (všetky migrácie). Pred každým príkazom pustí na rad ostatné
// čakajúce požiadavky, aby sa súbežné zápisy naozaj prepletali – samotný príkaz je nedeliteľný ako v D1.
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { SQLOutputValue } from 'node:sqlite';
import type { Databaza, Prikaz } from '../../src/databaza.ts';

const MIGRACIE = new URL('../../migrations/', import.meta.url);

export class SkusobnaD1 implements Databaza {
  readonly sqlite = new DatabaseSync(':memory:');
  /** Koľko príkazov sa vykonalo. */
  prikazov = 0;
  /** Keď je nastavené, každý príkaz zlyhá touto chybou. */
  porucha: Error | null = null;

  constructor() {
    for (const subor of readdirSync(MIGRACIE).sort()) this.sqlite.exec(readFileSync(new URL(subor, MIGRACIE), 'utf8'));
  }

  prepare(sql: string): Prikaz {
    return this.prikaz(sql, {});
  }

  private prikaz(sql: string, hodnoty: Record<string, string | number>): Prikaz {
    const vykonaj = async (): Promise<{ riadky: Record<string, SQLOutputValue>[]; zmeny: number }> => {
      await new Promise((hotovo) => setImmediate(hotovo));
      this.prikazov += 1;
      if (this.porucha) throw this.porucha;
      const riadky = this.sqlite.prepare(sql).all(hodnoty);
      return { riadky, zmeny: Number(this.sqlite.prepare('SELECT changes() AS n').get()?.['n']) };
    };
    return {
      bind: (...h) => this.prikaz(sql, Object.fromEntries(h.map((x, i) => [`?${i + 1}`, x]))),
      first: async <T>() => ((await vykonaj()).riadky[0] ?? null) as T | null,
      all: async <T>() => ({ results: (await vykonaj()).riadky as T[] }),
      run: async () => ({ meta: { changes: (await vykonaj()).zmeny } }),
    };
  }

  pocet(tabulka: 'spravy' | 'krabicky'): number {
    return Number(this.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${tabulka}`).get()?.['n']);
  }
}
