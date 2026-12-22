import assert from 'node:assert/strict';
import { createHash, hkdfSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { dekodujKluc, klucZHlavicky, odtlacok, rovnake } from '../src/kluce.ts';
import { nacitajNastavenia } from '../src/nastavenia.ts';
import { novyKluc } from './support/rele.ts';

/** Vektor pre Orchideu (README, „Kľúč krabičky“): K = 00 01 02 … 1f. */
const VEKTOR = {
  kRele: 'fb7e33fd2308a933e057e9afc5ee642e0a802d799753af0cae9765d317e3c00a',
  bearer: '-34z_SMIqTPgV-mvxe5kLgqALXmXU68Mrpdl0xfjwAo',
  odtlacok: '697a4e67ab616b800581c5a463b6e1d98042b63ccfcc74f2047f756fe68c0a54',
};

describe('kľúče', () => {
  it('dekóduje kľúč na presne 32 bajtov a späť dá ten istý zápis', () => {
    for (let i = 0; i < 200; i++) {
      const kluc = novyKluc();
      const bajty = dekodujKluc(kluc);
      assert.equal(bajty?.length, 32);
      assert.equal(Buffer.from(bajty ?? []).toString('base64url'), kluc);
    }
  });

  it('odmietne krátky, dlhý, doplnený, nekanonický a štandardný base64 zápis', () => {
    const nuly = 'A'.repeat(43);
    assert.equal(dekodujKluc(nuly)?.length, 32);
    // „B“ na konci má nenulové nadbytočné bity – tie isté bajty, iný zápis.
    for (const zly of ['', 'A'.repeat(42), 'A'.repeat(44), `${nuly}=`, `${'A'.repeat(42)}B`, `${'A'.repeat(41)}+A`, `${'A'.repeat(41)}/A`, ` ${nuly}`, `${nuly}\n`, `${'A'.repeat(41)}áA`]) {
      assert.equal(dekodujKluc(zly), null, JSON.stringify(zly));
    }
  });

  it('z hlavičky berie len „Bearer <kľúč>“', () => {
    const kluc = novyKluc();
    assert.ok(klucZHlavicky(`Bearer ${kluc}`));
    assert.ok(klucZHlavicky(`bearer ${kluc}`), 'schéma nerozlišuje veľkosť písmen (RFC 9110)');
    for (const zla of [null, '', kluc, `Basic ${kluc}`, `Bearer  ${kluc}`, `Bearer ${kluc} `, `Bearer ${kluc}, Bearer ${kluc}`, 'Bearer ']) {
      assert.equal(klucZHlavicky(zla), null, JSON.stringify(zla));
    }
  });

  it('odtlačok je SHA-256 zo surových bajtov, nie z textu', async () => {
    const kluc = novyKluc();
    const surove = Buffer.from(kluc, 'base64url');
    assert.equal(await odtlacok(Uint8Array.from(surove)), createHash('sha256').update(surove).digest('hex'));
    assert.notEqual(await odtlacok(Uint8Array.from(surove)), createHash('sha256').update(kluc).digest('hex'));
  });

  it('porovnanie pozná rozdiel na začiatku, na konci aj v dĺžke', () => {
    const a = 'ab'.repeat(32);
    assert.ok(rovnake(a, a));
    for (const b of [`b${a.slice(1)}`, `${a.slice(0, -1)}a`, a.slice(1), `${a}a`, '']) assert.ok(!rovnake(a, b), b);
    assert.ok(!rovnake('', a));
  });

  it('vektor HKDF kľúča krabičky (K = 00 … 1f) sedí s README', async () => {
    const k = Uint8Array.from({ length: 32 }, (_, i) => i);
    const kRele = Buffer.from(hkdfSync('sha256', k, 'ORCHIDEA hlasenia v2', 'rele', 32));
    assert.equal(kRele.toString('hex'), VEKTOR.kRele);
    assert.equal(kRele.toString('base64url'), VEKTOR.bearer);
    const zHlavicky = klucZHlavicky(`Bearer ${VEKTOR.bearer}`);
    assert.ok(zHlavicky);
    assert.equal(await odtlacok(zHlavicky), VEKTOR.odtlacok);
    const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
    for (const hodnota of Object.values(VEKTOR)) assert.ok(readme.includes(hodnota), `README: ${hodnota}`);
  });
});

describe('nastavenia', () => {
  const dobre = { CITACI_KLUC: novyKluc(), REGISTRACNY_KLUC: novyKluc() };

  it('bez volieb platí limit 60 a samoregistrácia je vypnutá', async () => {
    const n = await nacitajNastavenia(dobre);
    assert.equal(n?.limitDen, 60);
    assert.equal(n?.samoregistracia, false);
  });

  it('samoregistráciu zapne len presné „ano“', async () => {
    assert.equal((await nacitajNastavenia({ ...dobre, SAMOREGISTRACIA: 'ano' }))?.samoregistracia, true);
    assert.equal((await nacitajNastavenia({ ...dobre, SAMOREGISTRACIA: 'nie' }))?.samoregistracia, false);
  });

  it('chýbajúce, krátke či rovnaké kľúče a zlé voľby sú chyba, nie predvolená hodnota', async () => {
    const zle = [
      {},
      { CITACI_KLUC: dobre.CITACI_KLUC },
      { REGISTRACNY_KLUC: dobre.REGISTRACNY_KLUC },
      { ...dobre, CITACI_KLUC: '' },
      { ...dobre, CITACI_KLUC: 'kratky' },
      { ...dobre, REGISTRACNY_KLUC: dobre.REGISTRACNY_KLUC.slice(1) },
      { CITACI_KLUC: dobre.CITACI_KLUC, REGISTRACNY_KLUC: dobre.CITACI_KLUC },
      ...['0', '-1', '1000', '6O', '', '1.5'].map((LIMIT_SPRAV_DEN) => ({ ...dobre, LIMIT_SPRAV_DEN })),
      ...['true', 'Ano', '1', ''].map((SAMOREGISTRACIA) => ({ ...dobre, SAMOREGISTRACIA })),
    ];
    for (const p of zle) assert.equal(await nacitajNastavenia(p), null, JSON.stringify(Object.keys(p)));
  });
});
