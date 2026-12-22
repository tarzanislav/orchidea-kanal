// Nastavenia Workera. Predvolene je všetko zakázané: čo chýba alebo má zlý tvar, relé zastaví (503), nikdy neotvorí.
import { dekodujKluc, odtlacok } from './kluce.ts';

export interface Prostredie {
  /** Tajomstvo: kľúč na čítanie správ a stavu (server zberača). */
  readonly CITACI_KLUC?: string | undefined;
  /** Tajomstvo: kľúč na zápis, vypnutie a zapnutie krabičiek (vlastník). */
  readonly REGISTRACNY_KLUC?: string | undefined;
  readonly LIMIT_SPRAV_DEN?: string | undefined;
  readonly SAMOREGISTRACIA?: string | undefined;
}

export interface Nastavenia {
  readonly odtlacokCitacieho: string;
  readonly odtlacokRegistracneho: string;
  readonly limitDen: number;
  readonly samoregistracia: boolean;
}

export const PREDVOLENY_LIMIT_DEN = 60;

/** `null` = nastavenie je neúplné alebo chybné a relé nesmie nič obslúžiť. */
export async function nacitajNastavenia(p: Prostredie): Promise<Nastavenia | null> {
  const citaci = dekodujKluc(p.CITACI_KLUC ?? '');
  const registracny = dekodujKluc(p.REGISTRACNY_KLUC ?? '');
  // Rovnaké kľúče by zo servera, ktorý len číta, urobili správcu krabičiek.
  if (!citaci || !registracny || p.CITACI_KLUC === p.REGISTRACNY_KLUC) return null;
  const limit = p.LIMIT_SPRAV_DEN ?? String(PREDVOLENY_LIMIT_DEN);
  const samoregistracia = p.SAMOREGISTRACIA ?? 'nie';
  if (!/^[1-9]\d{0,2}$/.test(limit) || !['ano', 'nie'].includes(samoregistracia)) return null;
  return {
    odtlacokCitacieho: await odtlacok(citaci),
    odtlacokRegistracneho: await odtlacok(registracny),
    limitDen: Number(limit),
    samoregistracia: samoregistracia === 'ano',
  };
}
