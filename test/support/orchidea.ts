// Prepis pravidiel, ktorými Orchidea číta odpoveď relé a ukladá správy (sklenik/korene/src/hlasenia.rs, stav
// z 22. 12. 2026: platna_tema, platne_id, adresa_poll, polia_json, rozober_poll, tvar_spravy, riadok_surovy
// a z_riadku_suroveho). Zmluva: čo relé vydá, musí tento kód prečítať. Keď sa zmení Rust, zmeň aj prepis.

export interface Prijata {
  readonly id: string;
  readonly cas: number;
  readonly sprava: string;
}

export const platnaTema = (t: string): boolean => /^[A-Za-z0-9_-]{24,64}$/.test(t);
export const platneId = (id: string): boolean => /^[A-Za-z0-9]{1,32}$/.test(id);

export const adresaPoll = (rele: string, tema: string, od: string | null): string =>
  `${rele}/${tema}/json?poll=1&since=${od !== null && platneId(od) ? od : 'all'}`;

type Hodnota = { readonly text: string } | { readonly cislo: string } | 'ine';

/** polia_json: polia najvyššej úrovne jedného objektu; reťazec musí začínať úvodzovkou, číslo číslicou alebo „-“. */
function poliaJson(riadok: string): Map<string, Hodnota> | null {
  let data: unknown;
  try {
    data = JSON.parse(riadok);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const polia = new Map<string, Hodnota>();
  for (const [kluc, h] of Object.entries(data)) {
    polia.set(kluc, typeof h === 'string' ? { text: h } : typeof h === 'number' ? { cislo: String(h) } : 'ine');
  }
  return polia;
}

/** rozober_poll: len udalosti `message` s touto témou, platným id, kladným celým časom a textovou správou. */
export function rozoberPoll(telo: string, tema: string): Prijata[] {
  const prijate: Prijata[] = [];
  for (const riadok of telo.split('\n').filter((r) => r.trim() !== '')) {
    const polia = poliaJson(riadok);
    const text = (kluc: string): string | null => {
      const h = polia?.get(kluc);
      return h !== undefined && h !== 'ine' && 'text' in h ? h.text : null;
    };
    if (!polia || text('event') !== 'message' || text('topic') !== tema) continue;
    const id = text('id');
    const sprava = text('message');
    if (id === null || sprava === null) continue;
    const h = polia.get('time');
    // Rust: c.parse::<u64>().unwrap_or(0) – desatinné ani záporné číslo neprejde.
    const cas = h !== undefined && h !== 'ine' && 'cislo' in h && /^\d+$/.test(h.cislo) ? Number(h.cislo) : 0;
    if (platneId(id) && cas > 0) prijate.push({ id, cas, sprava });
  }
  return prijate;
}

/** tvar_spravy: čo server zberača uloží (dnešná verzia pozná len OH1); inak je to „smeti“. */
export function tvarSpravy(sprava: string): { pseudonym: string; telo: string } | null {
  const cast = /^(\S+) (\S+) ([\s\S]+)$/.exec(sprava.trim());
  const [, predpona, pseudonym = '', telo = ''] = cast ?? [];
  const ok = predpona === 'OH1' && /^[0-9a-f]{16}$/.test(pseudonym) && telo.length >= 112 && telo.length <= 4096 && /^[A-Za-z0-9+/=]+$/.test(telo);
  return ok ? { pseudonym, telo } : null;
}

/** riadok_surovy → z_riadku_suroveho: riadok súboru SIFRA_… musí ísť prečítať späť. */
export const riadokSurovy = (p: Prijata): string => `${p.id} ${p.cas} ${p.sprava.trim()}\n`;
export function zRiadkuSuroveho(riadok: string): Prijata | null {
  const [, id = '', cas = '', sprava] = /^(\S+) (\d+) (.+)$/.exec(riadok.replace(/[\r\n]+$/, '')) ?? [];
  return sprava !== undefined && platneId(id) ? { id, cas: Number(cas), sprava } : null;
}

/** kolo_servera: stiahne, rozoberie a posunie `since` na posledné prijaté id. */
export class ServerZberaca {
  posledne: string | null = null;
  readonly ulozene = new Map<string, Prijata>();
  private readonly stiahni: (adresa: string) => Promise<string>;
  private readonly rele: string;
  private readonly tema: string;

  constructor(rele: string, tema: string, stiahni: (adresa: string) => Promise<string>) {
    this.rele = rele;
    this.tema = tema;
    this.stiahni = stiahni;
  }

  async kolo(): Promise<number> {
    const prijate = rozoberPoll(await this.stiahni(adresaPoll(this.rele, this.tema, this.posledne)), this.tema);
    for (const p of prijate) this.ulozene.set(p.id, p);
    this.posledne = prijate.at(-1)?.id ?? this.posledne;
    return prijate.length;
  }
}
