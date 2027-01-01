// Tvar správy, témy a id – jediné miesto, kde relé pozná formát Orchidey. Telo správy sa nikdy nedekóduje: relé
// kontroluje len predponu, pseudonym, dĺžku a znaky. Keď Orchidea tvar zmení, mení sa len tento súbor a jeho testy.

/** Najdlhší riadok správy v bajtoch (limit záložného ntfy.sh – dlhšia správa by sa tam stala prílohou). */
export const NAJVIAC_SPRAVA_B = 4096;

interface Tvar {
  readonly predpona: string;
  readonly telo: RegExp;
  /** Najkratšie telo v znakoch. OH1: 65 B bod P-256 + 1 B textu + 16 B značka. OH2: 16 B soľ + 8 B počítadlo + 1 B textu + 16 B značka. */
  readonly najmenej: number;
  /** Môže mať zápis base64 túto dĺžku? */
  readonly dlzka: (n: number) => boolean;
}

/** Známe verzie formátu. OH1 má štandardné base64 s doplnením „=“, OH2 base64url bez neho (spoločný kľúč, 31. 12. 2026). */
const TVARY: readonly Tvar[] = [
  { predpona: 'OH1', telo: /^[A-Za-z0-9+/]+={0,2}$/, najmenej: 112, dlzka: (n) => n % 4 === 0 },
  { predpona: 'OH2', telo: /^[A-Za-z0-9_-]+$/, najmenej: 55, dlzka: (n) => n % 4 !== 1 },
];

const PSEUDONYM = /^[0-9a-f]{16}$/;
const TEMA = /^[A-Za-z0-9_-]{24,64}$/;
const ODTLACOK = /^[0-9a-f]{64}$/;

export const jePseudonym = (text: string): boolean => PSEUDONYM.test(text);
export const jeTema = (text: string): boolean => TEMA.test(text);
export const jeOdtlacok = (text: string): boolean => ODTLACOK.test(text);

export interface Sprava {
  readonly pseudonym: string;
  /** Celý riadok tak, ako prišiel. */
  readonly riadok: string;
  /** Tie isté bajty – z nich je odtlačok správy. */
  readonly bajty: Uint8Array<ArrayBuffer>;
}

/**
 * Prečíta `OH1|OH2 <pseudonym> <telo>`: presne jeden riadok ASCII bez nového riadka na konci, dve medzery.
 * Čokoľvek iné (aj neplatné UTF-8) je `null`.
 */
export function rozoberSpravu(bajty: Uint8Array<ArrayBuffer>): Sprava | null {
  if (bajty.length > NAJVIAC_SPRAVA_B || !bajty.every((b) => b >= 0x20 && b <= 0x7e)) return null;
  const riadok = new TextDecoder().decode(bajty);
  const [predpona, pseudonym, telo, ...navyse] = riadok.split(' ');
  if (pseudonym === undefined || telo === undefined || navyse.length > 0 || !jePseudonym(pseudonym)) return null;
  const tvar = TVARY.find((t) => t.predpona === predpona);
  if (!tvar || telo.length < tvar.najmenej || !tvar.dlzka(telo.length) || !tvar.telo.test(telo)) return null;
  return { pseudonym, riadok, bajty };
}

/** Id správy: `m` a poradie na 14 číslic – rastie aj ako text a nikdy sa nepomýli s unixovým časom. */
export const idZPoradia = (poradie: number): string => `m${String(poradie).padStart(14, '0')}`;

/** Čas správy (unixové sekundy) je súčasťou poradia, takže id a čas nikdy neidú proti sebe. */
export const casZPoradia = (poradie: number): number => Math.floor(poradie / 1000);

export interface Od {
  /** Vráť správy s poradím väčším ako toto. */
  readonly poradie: number;
  /** Je to id konkrétnej správy? Ak ju relé nepozná, začne sa od začiatku. */
  readonly id: boolean;
}

/**
 * `since`: vlastné id, unixový čas v sekundách (vrátane, ako ntfy) alebo `all`. Všetko neznáme – preklep, cudzie id
 * z ntfy.sh – znamená od začiatku, aby sa žiadna správa nestratila.
 */
export function rozoberSince(since: string | null): Od {
  const id = /^m(\d{14})$/.exec(since ?? '');
  if (id) return { poradie: Number(id[1]), id: true };
  if (since !== null && /^\d{1,11}$/.test(since)) return { poradie: Number(since) * 1000 - 1, id: false };
  return { poradie: 0, id: false };
}
