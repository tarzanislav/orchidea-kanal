// Všetko SQL relé je tu, vždy s parametrami (?1, ?2 …). Každé pravidlo, ktoré musí platiť aj pri súbežných
// požiadavkách (limit, opakovanie, samoregistrácia), je v jedinom príkaze – D1 príkazy jednej databázy radí za sebou.

import type { Od } from './tvar.ts';

/** Časť rozhrania D1, ktorú relé používa; v testoch ju nahrádza node:sqlite. */
export interface Prikaz {
  bind(...hodnoty: (string | number)[]): Prikaz;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ readonly results: T[] }>;
  run(): Promise<{ readonly meta: { readonly changes: number } }>;
}
export interface Databaza {
  prepare(sql: string): Prikaz;
}

export const DEN_MS = 86_400_000;
/** Správy sa mažú po toľkých dňoch. */
export const UCHOVANIE_DNI = 30;
/** Tá istá správa krabičky sa v tej istej téme v tomto okne neuloží druhýkrát. */
export const OKNO_OPAKOVANIA_MS = DEN_MS;
/** Najviac správ v jednej odpovedi: 100 × (4 096 B + obal) < 0,5 MiB – klient dovolí 4 MiB, bezplatný plán 10 ms CPU. */
export const NAJVIAC_RIADKOV = 100;
/** Strop zapísaných krabičiek (veľkosť odpovede stavu a databázy). */
export const NAJVIAC_KRABICIEK = 500;
export const NAJVIAC_SAMOREGISTRACII_DEN = 3;
/** Mazanie: 20 dávok po 500 správ na jeden beh; bezplatný plán dovolí 50 dopytov na spustenie. */
export const DAVKA_MAZANIA = 500;
export const NAJVIAC_DAVOK = 20;

/** Začiatok dňa UTC v milisekundách. */
export const zaciatokDna = (teraz: number): number => teraz - (teraz % DEN_MS);

export interface Krabicka {
  readonly pseudonym: string;
  readonly odtlacok: string;
  readonly tema: string;
  readonly zapnuta: number;
}

const KRABICKA = 'SELECT pseudonym, odtlacok, tema, zapnuta FROM krabicky';

export const krabickaPodlaKluca = (db: Databaza, odtlacok: string): Promise<Krabicka | null> =>
  db.prepare(`${KRABICKA} WHERE odtlacok = ?1`).bind(odtlacok).first<Krabicka>();

export type Ulozenie =
  | { readonly druh: 'ulozena' | 'opakovana'; readonly poradie: number }
  | { readonly druh: 'nad_limit' | 'nepovolena' };

export interface NovaSprava {
  readonly krabicka: Krabicka;
  readonly odtlacokSpravy: string;
  readonly riadok: string;
  readonly teraz: number;
  readonly limitDen: number;
}

/**
 * Uloží správu, ak je krabička stále zapnutá, správa nie je opakovaná a krabička je pod denným limitom. Opakovaná je
 * len v tej istej téme: po presune krabičky by inak relé potvrdilo správu, ktorú v novej téme nikto neprečíta.
 */
export async function ulozSpravu(db: Databaza, s: NovaSprava): Promise<Ulozenie> {
  const { pseudonym, odtlacok, tema } = s.krabicka;
  const okno = s.teraz - OKNO_OPAKOVANIA_MS;
  const ulozena = await db
    .prepare(
      `INSERT INTO spravy (poradie, tema, krabicka, odtlacok, sprava)
       SELECT MAX(?1, COALESCE((SELECT MAX(poradie) FROM spravy), 0) + 1), k.tema, k.pseudonym, ?2, ?3
       FROM krabicky AS k
       WHERE k.pseudonym = ?4 AND k.odtlacok = ?5 AND k.tema = ?6 AND k.zapnuta = 1
         AND NOT EXISTS (SELECT 1 FROM spravy AS o WHERE o.krabicka = k.pseudonym AND o.tema = k.tema AND o.poradie > ?7 AND o.odtlacok = ?2)
         AND (SELECT COUNT(*) FROM spravy AS d WHERE d.krabicka = k.pseudonym AND d.poradie >= ?8) < ?9
       RETURNING poradie`,
    )
    .bind(s.teraz, s.odtlacokSpravy, s.riadok, pseudonym, odtlacok, tema, okno, zaciatokDna(s.teraz), s.limitDen)
    .first<{ poradie: number }>();
  if (ulozena) return { druh: 'ulozena', poradie: ulozena.poradie };

  // Neuložila sa – zistíme prečo. Opakovaná správa má prednosť pred limitom: krabička dostane pôvodné id.
  const povodna = await db
    .prepare('SELECT poradie FROM spravy WHERE krabicka = ?1 AND poradie > ?2 AND odtlacok = ?3 AND tema = ?4 ORDER BY poradie LIMIT 1')
    .bind(pseudonym, okno, s.odtlacokSpravy, tema)
    .first<{ poradie: number }>();
  if (povodna) return { druh: 'opakovana', poradie: povodna.poradie };
  const teraz = await krabickaPodlaKluca(db, odtlacok);
  return { druh: teraz?.zapnuta === 1 && teraz.tema === tema ? 'nad_limit' : 'nepovolena' };
}

export interface RiadokSpravy {
  readonly poradie: number;
  readonly sprava: string;
}

/**
 * Správy témy od najstaršej, najviac 100. Id, ktoré v téme nie je, znamená od začiatku: buď je to preklep, alebo správa
 * už bola zmazaná – maže sa od najstarších, takže pred ňou aj tak nič neostalo a nič sa nevynechá.
 */
export async function spravyTemy(db: Databaza, tema: string, od: Od): Promise<RiadokSpravy[]> {
  const { results } = await db
    .prepare(
      `SELECT poradie, sprava FROM spravy
       WHERE tema = ?1 AND poradie >
         CASE WHEN ?3 = 1 AND NOT EXISTS (SELECT 1 FROM spravy AS z WHERE z.poradie = ?2 AND z.tema = ?1) THEN 0 ELSE ?2 END
       ORDER BY poradie LIMIT ?4`,
    )
    .bind(tema, od.poradie, od.id ? 1 : 0, NAJVIAC_RIADKOV)
    .all<RiadokSpravy>();
  return results;
}

export interface UdajeKrabicky {
  readonly pseudonym: string;
  readonly odtlacok: string;
  readonly tema: string;
}

export type Zapis = 'zapisana' | 'bez_zmeny' | 'vymenena' | 'ine_udaje' | 'kluc_pouzity' | 'plno';

/** Zapíše krabičku. Iný kľúč alebo tému existujúcej krabičky zmení len s `vymenit`; vypnutá ostane vypnutá. */
export async function zapisKrabicku(db: Databaza, u: UdajeKrabicky, vymenit: boolean, teraz: number): Promise<Zapis> {
  const nova = await db
    .prepare(
      `INSERT INTO krabicky (pseudonym, odtlacok, tema, zapisana)
       SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM krabicky) < ?5
       ON CONFLICT DO NOTHING`,
    )
    .bind(u.pseudonym, u.odtlacok, u.tema, teraz, NAJVIAC_KRABICIEK)
    .run();
  if (nova.meta.changes > 0) return 'zapisana';
  const stara = await db.prepare(`${KRABICKA} WHERE pseudonym = ?1`).bind(u.pseudonym).first<Krabicka>();
  if (stara?.odtlacok === u.odtlacok && stara.tema === u.tema) return 'bez_zmeny';
  const ina = await krabickaPodlaKluca(db, u.odtlacok);
  if (ina && ina.pseudonym !== u.pseudonym) return 'kluc_pouzity';
  if (!stara) return 'plno';
  if (!vymenit) return 'ine_udaje';
  await db.prepare('UPDATE krabicky SET odtlacok = ?2, tema = ?3 WHERE pseudonym = ?1').bind(u.pseudonym, u.odtlacok, u.tema).run();
  return 'vymenena';
}

/**
 * Samoregistrácia (len so zapnutým prepínačom): najviac 3 nové za deň, len na tému, ktorú už používa zapnutá krabička
 * zapísaná vlastníkom. Obsadený pseudonym ani kľúč sa nikdy neprepíše.
 */
export async function samoregistruj(db: Databaza, u: UdajeKrabicky, teraz: number): Promise<boolean> {
  const { meta } = await db
    .prepare(
      `INSERT INTO krabicky (pseudonym, odtlacok, tema, zapisana, sama)
       SELECT ?1, ?2, ?3, ?4, 1
       WHERE EXISTS (SELECT 1 FROM krabicky WHERE tema = ?3 AND zapnuta = 1 AND sama = 0)
         AND (SELECT COUNT(*) FROM krabicky WHERE sama = 1 AND zapisana >= ?5) < ?6
         AND (SELECT COUNT(*) FROM krabicky) < ?7
       ON CONFLICT DO NOTHING`,
    )
    .bind(u.pseudonym, u.odtlacok, u.tema, teraz, zaciatokDna(teraz), NAJVIAC_SAMOREGISTRACII_DEN, NAJVIAC_KRABICIEK)
    .run();
  return meta.changes > 0;
}

/** Vypne alebo zapne krabičku; `false` = taký pseudonym nie je zapísaný. */
export async function prepniKrabicku(db: Databaza, pseudonym: string, zapnuta: boolean): Promise<boolean> {
  const { meta } = await db
    .prepare('UPDATE krabicky SET zapnuta = ?2 WHERE pseudonym = ?1')
    .bind(pseudonym, zapnuta ? 1 : 0)
    .run();
  return meta.changes > 0;
}

export type Zmazanie = 'zmazana' | 'neznama' | 'zapnuta' | 'ma_spravy';

/** Zmaže krabičku, len ak je vypnutá a nemá uloženú žiadnu správu – obe podmienky platia v tom istom príkaze. */
export async function zmazKrabicku(db: Databaza, pseudonym: string): Promise<Zmazanie> {
  const { meta } = await db
    .prepare('DELETE FROM krabicky WHERE pseudonym = ?1 AND zapnuta = 0 AND NOT EXISTS (SELECT 1 FROM spravy WHERE krabicka = ?1)')
    .bind(pseudonym)
    .run();
  if (meta.changes > 0) return 'zmazana';
  const ostala = await db.prepare(`${KRABICKA} WHERE pseudonym = ?1`).bind(pseudonym).first<Krabicka>();
  if (!ostala) return 'neznama';
  return ostala.zapnuta === 1 ? 'zapnuta' : 'ma_spravy';
}

export interface StavKrabicky {
  readonly pseudonym: string;
  readonly zapnuta: number;
  readonly sama: number;
  readonly zapisana: number;
  readonly posledna: number | null;
  readonly dnes: number;
  readonly spolu: number;
}

export async function stavKrabiciek(db: Databaza, teraz: number): Promise<StavKrabicky[]> {
  const { results } = await db
    .prepare(
      `SELECT k.pseudonym, k.zapnuta, k.sama, k.zapisana,
         (SELECT MAX(s.poradie) FROM spravy AS s WHERE s.krabicka = k.pseudonym) AS posledna,
         (SELECT COUNT(*) FROM spravy AS s WHERE s.krabicka = k.pseudonym AND s.poradie >= ?1) AS dnes,
         (SELECT COUNT(*) FROM spravy AS s WHERE s.krabicka = k.pseudonym) AS spolu
       FROM krabicky AS k ORDER BY k.pseudonym`,
    )
    .bind(zaciatokDna(teraz))
    .all<StavKrabicky>();
  return results;
}

/** Zmaže správy staršie ako 30 dní po dávkach, od najstarších. `false` = dávky sa minuli a niečo mohlo ostať. */
export async function zmazStare(db: Databaza, teraz: number): Promise<boolean> {
  for (let i = 0; i < NAJVIAC_DAVOK; i++) {
    const { meta } = await db
      .prepare('DELETE FROM spravy WHERE poradie IN (SELECT poradie FROM spravy WHERE poradie < ?1 ORDER BY poradie LIMIT ?2)')
      .bind(teraz - UCHOVANIE_DNI * DEN_MS, DAVKA_MAZANIA)
      .run();
    if (meta.changes < DAVKA_MAZANIA) return true;
  }
  return false;
}
