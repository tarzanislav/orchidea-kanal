// Spoločné vzory OH2 od Orchidey (vetva a-ochrana-hlasenia, commit cd4d3888). Súbor sa needituje, len preberá.
// Relé telo nečíta – rozšifrovanie je len v tomto teste, aby bolo isté, že docs/pre-orchideu.md opisuje ten istý tvar.
import assert from 'node:assert/strict';
import { createDecipheriv, createHash, hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { rozoberSpravu } from '../src/tvar.ts';

interface Dobry {
  readonly meno: string;
  readonly pseudonym: string;
  readonly pocitadlo: string | number;
  readonly text: string;
  readonly riadok: string;
}
interface Zly {
  readonly meno: string;
  readonly tvar_ok: boolean;
  readonly vysledok: 'tvar' | 'znacka' | 'text' | 'opakovana' | 'nizsie_cislo';
  readonly riadok: string;
}
interface Vzory {
  readonly najmenej_sprava: number;
  readonly najviac_sprava: number;
  readonly sol: string;
  readonly skusobny_kluc: string;
  readonly k_rele: { readonly base64url: string; readonly sha256: string };
  readonly dobre: readonly Dobry[];
  readonly zle: readonly Zly[];
}

const V = JSON.parse(readFileSync(new URL('./vzory/oh2.json', import.meta.url), 'utf8')) as Vzory;
const K = Buffer.from(V.skusobny_kluc, 'hex');
const odvod = (info: Buffer, dlzka: number): Buffer => Buffer.from(hkdfSync('sha256', K, V.sol, info, dlzka));
const prijme = (riadok: string): boolean => rozoberSpravu(new TextEncoder().encode(riadok)) !== null;

/** Rozšifruje riadok podľa docs/pre-orchideu.md; pri zlej značke vyhodí chybu. */
function rozsifruj(riadok: string): { pocitadlo: bigint; obsah: Buffer } {
  const [predpona, pseudonym, telo = ''] = riadok.split(' ');
  const b = Buffer.from(telo, 'base64url');
  const kluc = odvod(Buffer.concat([Buffer.from('sprava'), b.subarray(0, 16)]), 44);
  const d = createDecipheriv('aes-256-gcm', kluc.subarray(0, 32), kluc.subarray(32));
  d.setAAD(Buffer.from(`${predpona} ${pseudonym}`));
  d.setAuthTag(b.subarray(-16));
  const vnutro = Buffer.concat([d.update(b.subarray(16, -16)), d.final()]);
  return { pocitadlo: vnutro.readBigUInt64BE(0), obsah: vnutro.subarray(8) };
}

describe('spoločné vzory OH2', () => {
  it('relé prijme všetky dobré vzory, najkratší má 76 a najdlhší 4 096 znakov', () => {
    for (const v of V.dobre) assert.ok(prijme(v.riadok), v.meno);
    const dlzky = V.dobre.map((v) => v.riadok.length);
    assert.deepEqual([Math.min(...dlzky), Math.max(...dlzky)], [V.najmenej_sprava, V.najviac_sprava]);
  });

  it('zo zlých vzorov prijme presne tie, ktoré sa bez kľúča nedajú rozoznať', () => {
    assert.ok(V.zle.length >= 18);
    for (const v of V.zle) assert.equal(prijme(v.riadok), v.tvar_ok, v.meno);
  });

  it('opísaný tvar sedí: počítadlo aj text vyjdú, zmenená správa neprejde', () => {
    for (const v of V.dobre) {
      const o = rozsifruj(v.riadok);
      assert.equal(o.pocitadlo, BigInt(v.pocitadlo), v.meno);
      assert.equal(o.obsah.toString('utf8'), v.text, v.meno);
    }
    for (const v of V.zle.filter((z) => z.vysledok === 'znacka')) assert.throws(() => rozsifruj(v.riadok), v.meno);
  });

  it('kľúč pre relé je ten istý ako v README', () => {
    const k = odvod(Buffer.from('rele'), 32);
    assert.equal(k.toString('base64url'), V.k_rele.base64url);
    assert.equal(createHash('sha256').update(k).digest('hex'), V.k_rele.sha256);
  });
});
