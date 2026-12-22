// Obsluha požiadaviek. Poradie je vždy rovnaké: cesta a metóda → nastavenia → kľúč → až potom telo a zápis.
// Kto nemá platný kľúč, dostane na každú tému, krabičku aj neexistujúcu adresu tú istú odpoveď 404.
import * as d1 from './databaza.ts';
import type { Databaza, Krabicka, StavKrabicky } from './databaza.ts';
import { klucZHlavicky, odtlacok, rovnake } from './kluce.ts';
import { nacitajNastavenia } from './nastavenia.ts';
import type { Nastavenia, Prostredie } from './nastavenia.ts';
import { TYP_JSON, TYP_RIADKY, chyba, json, nenajdene, odpoved } from './odpovede.ts';
import { citajTelo } from './telo.ts';
import { NAJVIAC_SPRAVA_B, casZPoradia, idZPoradia, jeOdtlacok, jePseudonym, jeTema, rozoberSince, rozoberSpravu } from './tvar.ts';
import type { Sprava } from './tvar.ts';
import { zapis } from './zaznam.ts';

export interface Kontext {
  readonly prostredie: Prostredie;
  readonly db: Databaza;
  /** Čas v milisekundách (v testoch pevný). */
  readonly teraz: () => number;
}

/** Najväčšie telo správcovských volaní. */
const NAJVIAC_SPRAVCA_B = 1024;

type Obsluha = (ziadost: Request, k: Kontext, n: Nastavenia, tema: string) => Promise<Response>;

interface Ciel {
  readonly metoda: 'GET' | 'POST';
  readonly obsluha: Obsluha;
  readonly tema: string;
}

/** Priradí ceste jedinú metódu a obsluhu – len podľa tvaru, bez pohľadu do databázy. */
function najdiCiel(cesta: string): Ciel | null {
  switch (cesta) {
    case '/_krabicky':
      return { metoda: 'POST', obsluha: zapisKrabicku, tema: '' };
    case '/_krabicky/vypni':
      return { metoda: 'POST', obsluha: (z, k, n) => prepniKrabicku(z, k, n, false), tema: '' };
    case '/_krabicky/zapni':
      return { metoda: 'POST', obsluha: (z, k, n) => prepniKrabicku(z, k, n, true), tema: '' };
    case '/_krabicky/zmaz':
      return { metoda: 'POST', obsluha: zmazKrabicku, tema: '' };
    case '/_stav':
      return { metoda: 'GET', obsluha: stav, tema: '' };
  }
  const [prazdne, tema = '', koncovka, ...navyse] = cesta.split('/');
  if (prazdne !== '' || navyse.length > 0 || !jeTema(tema)) return null;
  if (koncovka === undefined) return { metoda: 'POST', obsluha: prijmiSpravu, tema };
  return koncovka === 'json' ? { metoda: 'GET', obsluha: vydajSpravy, tema } : null;
}

export async function obsluz(ziadost: Request, k: Kontext): Promise<Response> {
  try {
    const url = new URL(ziadost.url);
    // Kľúč nikdy nesmie ísť nešifrovaným spojením; zle nastavený klient to zistí hneď.
    const ciel = url.protocol === 'https:' ? najdiCiel(url.pathname) : null;
    if (!ciel) return nenajdene();
    if (ziadost.method !== ciel.metoda) return chyba(405, 'zla_metoda', { Allow: ciel.metoda });
    const nastavenia = await nacitajNastavenia(k.prostredie);
    if (!nastavenia) {
      zapis('zle_nastavenie');
      return chyba(503, 'nedostupne');
    }
    return await ciel.obsluha(ziadost, k, nastavenia, ciel.tema);
  } catch {
    // Bez textu výnimky: mohol by obsahovať údaje. Krabička správu zopakuje alebo pošle záložnou cestou.
    zapis('vynimka');
    return chyba(503, 'nedostupne', { 'Retry-After': '300' });
  }
}

/** Má požiadavka kľúč s týmto odtlačkom? */
async function maKluc(ziadost: Request, ocakavany: string): Promise<boolean> {
  const kluc = klucZHlavicky(ziadost.headers.get('Authorization'));
  return kluc !== null && rovnake(await odtlacok(kluc), ocakavany);
}

/** Čítací a registračný kľúč nikdy nesmie byť zároveň kľúčom krabičky – platí pre vlastníka aj samoregistráciu. */
const jeKlucRele = (n: Nastavenia, odtlacokKluca: string): boolean =>
  rovnake(odtlacokKluca, n.odtlacokCitacieho) || rovnake(odtlacokKluca, n.odtlacokRegistracneho);

// ---------------------------------------------------------------------------------------------------------------
// Správy: krabička → relé → server zberača
// ---------------------------------------------------------------------------------------------------------------

/** Riadok s piatimi poľami, ktoré vyžaduje parser Orchidey (rovnaké mená ako ntfy). */
const akoNtfy = (poradie: number, tema: string, sprava: string): string =>
  `${JSON.stringify({ id: idZPoradia(poradie), time: casZPoradia(poradie), event: 'message', topic: tema, message: sprava })}\n`;

type Telo = Sprava | 'privelka' | 'zly_tvar';

async function citajSpravu(ziadost: Request): Promise<Telo> {
  const bajty = await citajTelo(ziadost, NAJVIAC_SPRAVA_B);
  return bajty === null ? 'privelka' : (rozoberSpravu(bajty) ?? 'zly_tvar');
}

const prijmiSpravu: Obsluha = async (ziadost, k, n, tema) => {
  const kluc = klucZHlavicky(ziadost.headers.get('Authorization'));
  if (!kluc) return nenajdene();
  const odtlacokKluca = await odtlacok(kluc);
  let krabicka = await d1.krabickaPodlaKluca(k.db, odtlacokKluca);
  let telo: Telo | undefined;
  if (!krabicka && n.samoregistracia && !jeKlucRele(n, odtlacokKluca)) {
    telo = await citajSpravu(ziadost);
    if (typeof telo === 'string') return nenajdene();
    const nova = { pseudonym: telo.pseudonym, odtlacok: odtlacokKluca, tema };
    if (await d1.samoregistruj(k.db, nova, k.teraz())) zapis('krabicka_sama');
    krabicka = await d1.krabickaPodlaKluca(k.db, odtlacokKluca);
  }
  if (!smiePisat(krabicka, odtlacokKluca, tema)) return nenajdene();

  // Odtiaľto je krabička overená – odpovede jej už môžu povedať, čo je zle.
  telo ??= await citajSpravu(ziadost);
  if (telo === 'privelka') {
    zapis('sprava_privelka');
    return chyba(413, 'privelka_sprava');
  }
  if (telo === 'zly_tvar') {
    zapis('sprava_zly_tvar');
    return chyba(400, 'zly_tvar');
  }
  if (telo.pseudonym !== krabicka.pseudonym) {
    zapis('sprava_cudzi_pseudonym');
    return chyba(403, 'cudzi_pseudonym');
  }
  const teraz = k.teraz();
  const odtlacokSpravy = await odtlacok(telo.bajty);
  const vysledok = await d1.ulozSpravu(k.db, { krabicka, odtlacokSpravy, riadok: telo.riadok, teraz, limitDen: n.limitDen });
  switch (vysledok.druh) {
    case 'nepovolena':
      return nenajdene();
    case 'nad_limit': {
      zapis('sprava_nad_limit');
      const doPolnoci = Math.ceil((d1.zaciatokDna(teraz) + d1.DEN_MS - teraz) / 1000);
      return chyba(429, 'denny_limit', { 'Retry-After': String(doPolnoci) });
    }
    case 'ulozena':
    case 'opakovana':
      zapis(vysledok.druh === 'ulozena' ? 'sprava_ulozena' : 'sprava_opakovana');
      return odpoved(200, akoNtfy(vysledok.poradie, tema, telo.riadok), TYP_JSON);
  }
};

function smiePisat(krabicka: Krabicka | null, odtlacokKluca: string, tema: string): krabicka is Krabicka {
  return krabicka !== null && rovnake(krabicka.odtlacok, odtlacokKluca) && krabicka.tema === tema && krabicka.zapnuta === 1;
}

const vydajSpravy: Obsluha = async (ziadost, k, n, tema) => {
  if (!(await maKluc(ziadost, n.odtlacokCitacieho))) return nenajdene();
  const { searchParams } = new URL(ziadost.url);
  // Trvalé spojenie (ntfy bez poll=1) relé nevie.
  if (searchParams.get('poll') !== '1') return chyba(400, 'len_poll');
  const riadky = await d1.spravyTemy(k.db, tema, rozoberSince(searchParams.get('since')));
  return odpoved(200, riadky.map((r) => akoNtfy(r.poradie, tema, r.sprava)).join(''), TYP_RIADKY);
};

// ---------------------------------------------------------------------------------------------------------------
// Správa krabičiek (vlastník)
// ---------------------------------------------------------------------------------------------------------------

/** Malý objekt JSON presne s dovolenými kľúčmi; čokoľvek iné je `null`. */
async function citajObjekt(ziadost: Request, povolene: readonly string[]): Promise<Record<string, unknown> | null> {
  const bajty = await citajTelo(ziadost, NAJVIAC_SPRAVCA_B);
  if (!bajty) return null;
  try {
    const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bajty));
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
    return Object.keys(data).every((kluc) => povolene.includes(kluc)) ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const ZAPISY: Readonly<Record<d1.Zapis, () => Response>> = {
  zapisana: () => {
    zapis('krabicka_zapisana');
    return json({ vysledok: 'zapisana' });
  },
  vymenena: () => {
    zapis('krabicka_vymenena');
    return json({ vysledok: 'vymenena' });
  },
  bez_zmeny: () => json({ vysledok: 'bez_zmeny' }),
  ine_udaje: () => chyba(409, 'krabicka_ma_ine_udaje'),
  kluc_pouzity: () => chyba(409, 'kluc_ma_ina_krabicka'),
  plno: () => chyba(409, 'plno'),
};

const zapisKrabicku: Obsluha = async (ziadost, k, n) => {
  if (!(await maKluc(ziadost, n.odtlacokRegistracneho))) return nenajdene();
  const telo = await citajObjekt(ziadost, ['pseudonym', 'odtlacok', 'tema', 'vymenit']);
  const { pseudonym, odtlacok: kluc, tema, vymenit = false } = telo ?? {};
  if (typeof pseudonym !== 'string' || typeof kluc !== 'string' || typeof tema !== 'string' || typeof vymenit !== 'boolean') return chyba(400, 'zle_udaje');
  if (!jePseudonym(pseudonym) || !jeOdtlacok(kluc) || !jeTema(tema)) return chyba(400, 'zle_udaje');
  if (jeKlucRele(n, kluc)) return chyba(400, 'zle_udaje');
  return ZAPISY[await d1.zapisKrabicku(k.db, { pseudonym, odtlacok: kluc, tema }, vymenit, k.teraz())]();
};

/** Telo `{"pseudonym"}`; čokoľvek iné je `null`. */
async function citajPseudonym(ziadost: Request): Promise<string | null> {
  const pseudonym = (await citajObjekt(ziadost, ['pseudonym']))?.['pseudonym'];
  return typeof pseudonym === 'string' && jePseudonym(pseudonym) ? pseudonym : null;
}

async function prepniKrabicku(ziadost: Request, k: Kontext, n: Nastavenia, zapnuta: boolean): Promise<Response> {
  if (!(await maKluc(ziadost, n.odtlacokRegistracneho))) return nenajdene();
  const pseudonym = await citajPseudonym(ziadost);
  if (pseudonym === null) return chyba(400, 'zle_udaje');
  if (!(await d1.prepniKrabicku(k.db, pseudonym, zapnuta))) return chyba(404, 'neznama_krabicka');
  zapis(zapnuta ? 'krabicka_zapnuta' : 'krabicka_vypnuta');
  return json({ vysledok: zapnuta ? 'zapnuta' : 'vypnuta' });
}

const zmazKrabicku: Obsluha = async (ziadost, k, n) => {
  if (!(await maKluc(ziadost, n.odtlacokRegistracneho))) return nenajdene();
  const pseudonym = await citajPseudonym(ziadost);
  if (pseudonym === null) return chyba(400, 'zle_udaje');
  switch (await d1.zmazKrabicku(k.db, pseudonym)) {
    case 'neznama':
      return chyba(404, 'neznama_krabicka');
    case 'zapnuta':
      return chyba(409, 'krabicka_je_zapnuta');
    case 'ma_spravy':
      return chyba(409, 'krabicka_ma_spravy');
    case 'zmazana':
      zapis('krabicka_zmazana');
      return json({ vysledok: 'zmazana' });
  }
};

const sekundy = (ms: number): number => Math.floor(ms / 1000);

const popis = (s: StavKrabicky) => ({
  pseudonym: s.pseudonym,
  stav: s.zapnuta === 1 ? 'zapnuta' : 'vypnuta',
  zapisala_sa_sama: s.sama === 1,
  zapisana: sekundy(s.zapisana),
  // null = za posledných 30 dní neprišlo nič
  posledna_sprava: s.posledna === null ? null : casZPoradia(s.posledna),
  sprav_dnes: s.dnes,
  sprav_ulozenych: s.spolu,
});

const stav: Obsluha = async (ziadost, k, n) => {
  if (!(await maKluc(ziadost, n.odtlacokCitacieho))) return nenajdene();
  const teraz = k.teraz();
  const krabicky = await d1.stavKrabiciek(k.db, teraz);
  return json({ cas: sekundy(teraz), limit_den: n.limitDen, samoregistracia: n.samoregistracia, krabicky: krabicky.map(popis) });
};

// ---------------------------------------------------------------------------------------------------------------
// Plánovač
// ---------------------------------------------------------------------------------------------------------------

/**
 * Denné mazanie starých správ. Porucha aj nedokončené mazanie skončia výnimkou (len s kódom), aby bol beh plánovača
 * v Cloudflare označený ako neúspešný – záznamy sú vypnuté a inak by si to nikto nevšimol. Ďalší beh pokračuje.
 */
export async function upratuj(db: Databaza, teraz: number): Promise<void> {
  let hotovo: boolean;
  try {
    hotovo = await d1.zmazStare(db, teraz);
  } catch {
    zapis('mazanie_zlyhalo');
    throw new Error('mazanie_zlyhalo');
  }
  if (!hotovo) {
    zapis('mazanie_nedokoncene');
    throw new Error('mazanie_nedokoncene');
  }
  zapis('mazanie_hotove');
}
