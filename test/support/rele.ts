// Relé v pamäti pre jednotkové testy: skutočný kód Workera, databáza nad node:sqlite a hodiny, ktoré riadi test.
import { createHash, randomBytes } from 'node:crypto';
import { obsluz } from '../../src/obsluha.ts';
import type { Prostredie } from '../../src/nastavenia.ts';
import { SkusobnaD1 } from './d1.ts';

/** Všetko, čo kód zapísal do záznamu (test útokov kontroluje, že sú to len kódy udalostí). */
export const zaznamy: unknown[][] = [];
console.log = (...udaje: unknown[]): void => void zaznamy.push(udaje);

export const RELE = 'https://rele.example';
export const TEMA = 'skusobna-tema-0123456789ABCDEF';
/** 2026-12-22 12:00:00 UTC */
export const POLUDNIE = Date.UTC(2026, 11, 22, 12);

export const novyKluc = (): string => randomBytes(32).toString('base64url');
export const odtlacokKluca = (kluc: string): string => createHash('sha256').update(Buffer.from(kluc, 'base64url')).digest('hex');

/** Správa: náhodné bajty dĺžky, akú má šifra textu s `text` bajtmi. OH1 nesie bod P-256, OH2 soľ a počítadlo. */
export const oh1 = (pseudonym: string, text = 40): string => `OH1 ${pseudonym} ${randomBytes(65 + text + 16).toString('base64')}`;
export const oh2 = (pseudonym: string, text = 40): string => `OH2 ${pseudonym} ${randomBytes(16 + 8 + text + 16).toString('base64url')}`;

export interface Odpoved {
  readonly stav: number;
  readonly hlavicky: Headers;
  readonly telo: string;
}

export interface Ziadost {
  readonly kluc?: string | undefined;
  readonly metoda?: string;
  readonly telo?: string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>;
  readonly hlavicky?: Record<string, string>;
}

export interface Krabicka {
  readonly pseudonym: string;
  readonly kluc: string;
  readonly tema: string;
}

export class Rele {
  readonly db = new SkusobnaD1();
  readonly citaci = novyKluc();
  readonly registracny = novyKluc();
  cas = POLUDNIE;
  prostredie: Prostredie;

  constructor(prostredie: Prostredie = {}) {
    this.prostredie = { CITACI_KLUC: this.citaci, REGISTRACNY_KLUC: this.registracny, ...prostredie };
  }

  async ziadaj(cesta: string, z: Ziadost = {}): Promise<Odpoved> {
    const headers: Record<string, string> = { ...(z.kluc === undefined ? {} : { Authorization: `Bearer ${z.kluc}` }), ...z.hlavicky };
    const init: RequestInit & { duplex?: 'half' } = { method: z.metoda ?? (z.telo === undefined ? 'GET' : 'POST'), headers };
    if (z.telo !== undefined) init.body = z.telo;
    if (z.telo instanceof ReadableStream) init.duplex = 'half';
    const adresa = cesta.startsWith('http') ? cesta : `${RELE}${cesta}`;
    const r = await obsluz(new Request(adresa, init), { prostredie: this.prostredie, db: this.db, teraz: () => this.cas });
    return { stav: r.status, hlavicky: r.headers, telo: await r.text() };
  }

  sprava(cesta: string, telo: unknown, kluc: string = this.registracny): Promise<Odpoved> {
    return this.ziadaj(cesta, { kluc, telo: JSON.stringify(telo) });
  }

  /** Zapíše novú krabičku cez skutočné volanie vlastníka. */
  async krabicka(pseudonym: string, tema = TEMA): Promise<Krabicka> {
    const kluc = novyKluc();
    const r = await this.sprava('/_krabicky', { pseudonym, odtlacok: odtlacokKluca(kluc), tema });
    if (r.stav !== 200) throw new Error(`zápis krabičky: ${r.stav} ${r.telo}`);
    return { pseudonym, kluc, tema };
  }

  posli(k: Krabicka, telo: string | Uint8Array<ArrayBuffer>): Promise<Odpoved> {
    return this.ziadaj(`/${k.tema}`, { kluc: k.kluc, telo });
  }

  citaj(since: string, tema = TEMA): Promise<Odpoved> {
    return this.ziadaj(`/${tema}/json?poll=1&since=${since}`, { kluc: this.citaci });
  }
}

export const idZ = (o: Odpoved): string => (JSON.parse(o.telo) as { id: string }).id;
export const idcka = (o: Odpoved): string[] => o.telo.split('\n').filter(Boolean).map((r) => (JSON.parse(r) as { id: string }).id);
