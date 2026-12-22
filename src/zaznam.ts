// Jediné miesto, ktoré smie písať do záznamu. Píše len kód udalosti – nikdy adresu, tému, pseudonym, IP, kľúč, obsah
// ani text výnimky (mohol by ich obsahovať). Typ nedovolí nič iné a test politiky stráži, že inde `console` nie je.

export type Udalost =
  | 'zle_nastavenie'
  | 'sprava_ulozena'
  | 'sprava_opakovana'
  | 'sprava_zly_tvar'
  | 'sprava_privelka'
  | 'sprava_cudzi_pseudonym'
  | 'sprava_nad_limit'
  | 'krabicka_zapisana'
  | 'krabicka_vymenena'
  | 'krabicka_sama'
  | 'krabicka_vypnuta'
  | 'krabicka_zapnuta'
  | 'krabicka_zmazana'
  | 'mazanie_hotove'
  | 'mazanie_nedokoncene'
  | 'mazanie_zlyhalo'
  | 'vynimka';

export function zapis(udalost: Udalost): void {
  console.log(udalost);
}
