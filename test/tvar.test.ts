import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { casZPoradia, idZPoradia, jeTema, rozoberSince, rozoberSpravu } from '../src/tvar.ts';
import { oh1, oh2 } from './support/rele.ts';

const P = '0123456789abcdef';
const bajty = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const rozober = (text: string) => rozoberSpravu(bajty(text));

describe('tvar správy', () => {
  it('prijme OH1 (base64 s doplnením) aj OH2 (base64url bez „=“) každej dĺžky textu', () => {
    for (let text = 1; text < 60; text++) {
      for (const riadok of [oh1(P, text), oh2(P, text)]) assert.deepEqual(rozober(riadok), { pseudonym: P, riadok, bajty: bajty(riadok) });
    }
  });

  it('prijme najväčšiu správu Orchidey (2 900 B textu) a presne 4 096 B, o bajt dlhšiu nie', () => {
    assert.ok(rozober(oh1(P, 2900)));
    const hlava = `OH2 ${P} `;
    assert.ok(rozober(hlava + 'A'.repeat(4096 - hlava.length)));
    assert.equal(rozober(hlava + 'A'.repeat(4097 - hlava.length)), null);
  });

  it('OH2: najkratší riadok má 76 B a najdlhší prenesie 3 016 B textu', () => {
    const najkratsi = oh2(P, 1);
    assert.equal(najkratsi.length, 76);
    assert.ok(rozober(najkratsi));
    assert.equal(rozober(`OH2 ${P} ${'A'.repeat(54)}`), null, 'bez textu');
    assert.equal(oh2(P, 3016).length, 4096);
    assert.ok(rozober(oh2(P, 3016)));
    assert.equal(rozober(oh2(P, 3017)), null);
  });

  it('nezamení si abecedy: OH1 s base64url a OH2 so štandardným base64 neprejdú', () => {
    const telo = 'A'.repeat(108);
    assert.ok(rozober(`OH1 ${P} ${telo}+/A=`));
    assert.equal(rozober(`OH1 ${P} ${telo}-_A=`), null);
    assert.ok(rozober(`OH2 ${P} ${telo}-_A`));
    assert.equal(rozober(`OH2 ${P} ${telo}+/A`), null);
    assert.equal(rozober(`OH2 ${P} ${telo}-_A=`), null, 'OH2 nemá doplnenie');
  });

  it('odmietne zlú predponu, pseudonym, medzery, dĺžku, nový riadok a znaky mimo ASCII', () => {
    const telo = 'A'.repeat(112);
    assert.ok(rozober(`OH1 ${P} ${telo}`));
    const zle = [
      '',
      'OH1',
      `OH1 ${P}`,
      `OH1 ${P} `,
      `OH3 ${P} ${telo}`,
      `oh1 ${P} ${telo}`,
      ` OH1 ${P} ${telo}`,
      `OH1  ${P} ${telo}`,
      `OH1 ${P}  ${telo}`,
      `OH1 ${P} ${telo} `,
      `OH1 ${P} ${telo} ${telo}`,
      `OH1 ${P.toUpperCase()} ${telo}`,
      `OH1 ${P.slice(1)} ${telo}`,
      `OH1 ${P}0 ${telo}`,
      `OH1 ${P} ${telo}A`,
      `OH1 ${P} ${'A'.repeat(108)}`,
      `OH1 ${P} ${telo}====`,
      `OH1 ${P} =${telo.slice(1)}`,
      `OH1 ${P} ${telo}\n`,
      `OH1 ${P} ${telo}\r\n`,
      `OH1 ${P} ${telo}\nOH1 ${P} ${telo}`,
      `OH1\t${P}\t${telo}`,
      `OH1 ${P} ${telo.slice(4)}ÁAA`,
      `OH1 ${P} ${telo.slice(1)}\0`,
      `\uFEFFOH1 ${P} ${telo}`,
      `OH2 ${P} ${'A'.repeat(54)}`,
      `OH2 ${P} ${'A'.repeat(57)}`,
      `{"id":"x"}`,
    ];
    for (const riadok of zle) assert.equal(rozober(riadok), null, JSON.stringify(riadok));
    assert.equal(rozoberSpravu(Uint8Array.of(...bajty(`OH1 ${P} ${telo.slice(4)}`), 0xff, 0xfe, 0xc0, 0x80)), null, 'zlé UTF-8');
  });

  it('téma má 24 až 64 znakov A–Z a–z 0–9 _ -', () => {
    for (const t of ['a'.repeat(24), 'a'.repeat(64), `${'A9_-'.repeat(6)}`]) assert.ok(jeTema(t), t);
    for (const t of ['a'.repeat(23), 'a'.repeat(65), `${'a'.repeat(24)}\n`, `${'a'.repeat(24)}.`, `${'a'.repeat(24)}%41`, 'á'.repeat(24)]) assert.ok(!jeTema(t), t);
  });
});

describe('id a since', () => {
  it('id je platné pre Orchideu, rastie aj ako text a nesie čas', () => {
    const poradia = [1, 999, 1000, 1_797_897_600_000, 1_797_897_600_001, 99_999_999_999_999];
    const idcka = poradia.map(idZPoradia);
    for (const id of idcka) assert.match(id, /^[A-Za-z0-9]{1,32}$/);
    assert.deepEqual([...idcka].sort(), idcka);
    assert.equal(casZPoradia(1_797_897_600_999), 1_797_897_600);
    for (const p of poradia) assert.deepEqual(rozoberSince(idZPoradia(p)), { poradie: p, id: true });
  });

  it('unixový čas je vrátane a všetko neznáme znamená od začiatku', () => {
    assert.deepEqual(rozoberSince('1797897600'), { poradie: 1_797_897_599_999, id: false });
    const odZaciatku = { poradie: 0, id: false };
    // id ntfy, čas v milisekundách, trvanie, preklepy
    for (const s of [null, '', 'all', 'none', '10m', 'wze9zgqK41', '1797897600000', '-5', '1.5', 'm123', 'M01797897600000', 'm01797897600000 ', 'm0179789760000O']) {
      assert.deepEqual(rozoberSince(s), odZaciatku, String(s));
    }
  });
});
