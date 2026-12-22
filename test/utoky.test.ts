// Útoky: cudzie kľúče, vypnutá krabička, cudzí pseudonym, skúšanie existencie tém, zahltenie, obrovské a pokazené telá,
// vkladanie SQL, poruchy databázy a zlé nastavenia. Predvolená odpoveď je vždy odmietnutie.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ulozSpravu } from '../src/databaza.ts';
import { HLAVICKY } from '../src/odpovede.ts';
import { upratuj } from '../src/obsluha.ts';
import { POLUDNIE, RELE, Rele, TEMA, idcka, novyKluc, odtlacokKluca, oh1, oh2, zaznamy } from './support/rele.ts';
import type { Odpoved } from './support/rele.ts';

const P1 = '0123456789abcdef';
const P2 = 'fedcba9876543210';
const INA_TEMA = 'neexistujuca-tema-0123456789';

const otlacok = (o: Odpoved): string => JSON.stringify([o.stav, [...o.hlavicky], o.telo]);

describe('prístup', () => {
  it('kto nemá kľúč, nerozozná existujúcu tému, krabičku ani adresu od vymyslenej', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const vypnuta = await r.krabicka(P2);
    await r.sprava('/_krabicky/vypni', { pseudonym: P2 });
    const pokusy = await Promise.all([
      r.ziadaj('/'),
      r.ziadaj('/robots.txt'),
      r.ziadaj(`/${TEMA}`, { telo: oh1(P1) }),
      r.ziadaj(`/${TEMA}`, { kluc: 'kratky', telo: oh1(P1) }),
      r.ziadaj(`/${TEMA}`, { kluc: novyKluc(), telo: oh1(P1) }),
      r.ziadaj(`/${TEMA}`, { kluc: novyKluc(), telo: oh1('0000000000000000') }),
      r.ziadaj(`/${TEMA}`, { kluc: novyKluc(), telo: 'smeti' }),
      r.ziadaj(`/${TEMA}`, { kluc: novyKluc(), telo: 'x'.repeat(9000) }),
      r.ziadaj(`/${INA_TEMA}`, { kluc: novyKluc(), telo: oh1(P1) }),
      r.ziadaj(`/${INA_TEMA}`, { kluc: k.kluc, telo: oh1(P1) }),
      r.ziadaj(`/${TEMA}`, { kluc: vypnuta.kluc, telo: oh1(P2) }),
      r.ziadaj(`/${TEMA}`, { kluc: vypnuta.kluc, telo: 'smeti' }),
      r.ziadaj(`/${TEMA}`, { kluc: r.citaci, telo: oh1(P1) }),
      r.ziadaj(`/${TEMA}`, { kluc: r.registracny, telo: oh1(P1) }),
      r.ziadaj(`/${TEMA}/json?poll=1`),
      r.ziadaj(`/${TEMA}/json?poll=1`, { kluc: k.kluc }),
      r.ziadaj(`/${TEMA}/json?poll=1`, { kluc: r.registracny }),
      r.ziadaj(`/${INA_TEMA}/json?poll=1`, { kluc: novyKluc() }),
      r.ziadaj('/_stav'),
      r.ziadaj('/_stav', { kluc: r.registracny }),
      r.ziadaj('/_stav', { kluc: k.kluc }),
      r.sprava('/_krabicky', { pseudonym: P1, odtlacok: 'a'.repeat(64), tema: TEMA }, r.citaci),
      r.sprava('/_krabicky', {}, novyKluc()),
      r.sprava('/_krabicky/vypni', { pseudonym: P1 }, r.citaci),
      r.sprava('/_krabicky/zapni', { pseudonym: P2 }, vypnuta.kluc),
      // Vypnutá krabička bez správ by sa správnym kľúčom zmazať dala.
      r.ziadaj('/_krabicky/zmaz', { telo: JSON.stringify({ pseudonym: P2 }) }),
      ...[r.citaci, k.kluc, vypnuta.kluc, novyKluc(), 'kratky'].map((kluc) => r.sprava('/_krabicky/zmaz', { pseudonym: P2 }, kluc)),
      r.sprava('/_krabicky/zmaz', { pseudonym: '0000000000000000' }, novyKluc()),
      r.sprava('/_krabicky/zmaz', 'smeti', novyKluc()),
    ]);
    assert.equal(pokusy[0]?.stav, 404);
    assert.equal(new Set(pokusy.map(otlacok)).size, 1);
    assert.equal(r.db.pocet('spravy'), 0);
    assert.equal(r.db.pocet('krabicky'), 2);
    assert.equal((await r.posli(k, oh1(P1))).stav, 200, 'útoky vlastnej krabičke neublížili');
  });

  it('zlá metóda je 405 podľa tvaru adresy, rovnako pre existujúcu aj vymyslenú tému', async () => {
    const r = new Rele();
    await r.krabicka(P1);
    for (const metoda of ['PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD', 'GET']) {
      const [a, b] = [await r.ziadaj(`/${TEMA}`, { metoda }), await r.ziadaj(`/${INA_TEMA}`, { metoda })];
      assert.equal(a.stav, 405, metoda);
      assert.equal(a.hlavicky.get('Allow'), 'POST');
      assert.equal(otlacok(a), otlacok(b));
    }
    for (const cesta of [`/${TEMA}/json`, '/_stav']) assert.equal((await r.ziadaj(cesta, { telo: 'x' })).hlavicky.get('Allow'), 'GET');
    for (const cesta of ['/_krabicky', '/_krabicky/zmaz']) assert.equal((await r.ziadaj(cesta)).hlavicky.get('Allow'), 'POST');
  });

  it('iné tvary adries sú 404: lomky navyše, percentá, krátke témy, publikovanie cez GET', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    for (const cesta of [`/${TEMA}/`, `//${TEMA}`, `/${TEMA}/json/`, `/${TEMA}/raw`, `/${TEMA}/sse`, `/${TEMA}/publish`, `/${TEMA},${TEMA}`, `/%73${TEMA.slice(1)}`, '/kratka', '/_krabicky/', '/_krabicky/zmaz/', '/_krabicky/zmazat', '/_STAV']) {
      assert.equal((await r.ziadaj(cesta, { kluc: k.kluc, telo: oh1(P1) })).stav, 404, cesta);
      assert.equal((await r.ziadaj(cesta, { kluc: r.citaci })).stav, 404, cesta);
    }
  });

  it('nešifrované http:// sa odmietne aj so správnym kľúčom', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const http = RELE.replace('https:', 'http:');
    assert.equal((await r.ziadaj(`${http}/${TEMA}`, { kluc: k.kluc, telo: oh1(P1) })).stav, 404);
    assert.equal((await r.ziadaj(`${http}/_stav`, { kluc: r.citaci })).stav, 404);
  });

  it('krabička píše len pod svojím pseudonymom; existujúci cudzí a vymyslený dajú tú istú odpoveď', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    await r.krabicka(P2);
    const [cudzi, vymysleny] = [await r.posli(k, oh1(P2)), await r.posli(k, oh2('0000000000000000'))];
    assert.equal(cudzi.stav, 403);
    assert.equal(otlacok(cudzi), otlacok(vymysleny));
    assert.equal(r.db.pocet('spravy'), 0);
  });

  it('vypnutie platí hneď, aj pre správy, ktoré sú práve na ceste', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const [spravy, vypnutie] = [Array.from({ length: 10 }, () => r.posli(k, oh1(P1))), r.sprava('/_krabicky/vypni', { pseudonym: P1 })];
    assert.equal((await vypnutie).stav, 200);
    const stavy = (await Promise.all(spravy)).map((o) => o.stav);
    assert.ok(stavy.every((s) => s === 200 || s === 404), stavy.join());
    assert.equal(r.db.pocet('spravy'), stavy.filter((s) => s === 200).length);
    const pred = r.db.pocet('spravy');
    assert.equal((await r.posli(k, oh1(P1))).stav, 404);
    assert.equal(r.db.pocet('spravy'), pred);
    await r.sprava('/_krabicky/zapni', { pseudonym: P1 });
    assert.equal((await r.posli(k, oh1(P1))).stav, 200);
  });
});

describe('druhá vrstva v databáze', () => {
  it('ak sa krabička medzi overením a zápisom vypne alebo jej vymenia kľúč či tému, príkaz SQL nič neuloží', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const overena = { pseudonym: P1, odtlacok: odtlacokKluca(k.kluc), tema: TEMA, zapnuta: 1 };
    const nova = { odtlacokSpravy: 'a'.repeat(64), riadok: oh1(P1), teraz: POLUDNIE, limitDen: 60 };
    for (const [stlpec, hodnota] of [['zapnuta', 0], ['tema', INA_TEMA], ['odtlacok', 'f'.repeat(64)]] as const) {
      const povodna = overena[stlpec];
      r.db.sqlite.prepare(`UPDATE krabicky SET ${stlpec} = ?`).run(hodnota);
      assert.deepEqual(await ulozSpravu(r.db, { krabicka: overena, ...nova }), { druh: 'nepovolena' }, stlpec);
      r.db.sqlite.prepare(`UPDATE krabicky SET ${stlpec} = ?`).run(povodna);
    }
    assert.equal(r.db.pocet('spravy'), 0);
    assert.equal((await ulozSpravu(r.db, { krabicka: overena, ...nova })).druh, 'ulozena');
  });
});

describe('telo', () => {
  const nekonecne = (zapocitaj: (n: number) => void): ReadableStream<Uint8Array> =>
    new ReadableStream({
      pull(c) {
        zapocitaj(1024);
        c.enqueue(new Uint8Array(1024).fill(65));
      },
    });

  it('nekonečné telo sa prestane čítať hneď za limitom', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    let precitane = 0;
    const o = await r.ziadaj(`/${TEMA}`, { kluc: k.kluc, telo: nekonecne((n) => (precitane += n)) });
    assert.equal(o.stav, 413);
    assert.ok(precitane <= 8 * 1024, `${precitane} B`);
  });

  it('bez platného kľúča sa telo nečíta vôbec', async () => {
    const r = new Rele();
    let precitane = 0;
    await r.ziadaj(`/${TEMA}`, { kluc: novyKluc(), telo: nekonecne((n) => (precitane += n)) });
    // Prvý kus si vyrovnávacia pamäť prúdu vezme sama pri vytvorení.
    assert.ok(precitane <= 1024, `${precitane} B`);
  });

  it('priveľké podľa Content-Length aj podľa skutočnej dĺžky je 413, nepravdivá dĺžka nepomôže', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const velke = 'A'.repeat(4097);
    assert.equal((await r.posli(k, velke)).stav, 413);
    for (const dlzka of ['10', 'abc', '-1', '4096']) {
      assert.equal((await r.ziadaj(`/${TEMA}`, { kluc: k.kluc, telo: velke, hlavicky: { 'Content-Length': dlzka } })).stav, 413, dlzka);
    }
    assert.equal((await r.ziadaj(`/${TEMA}`, { kluc: k.kluc, telo: oh1(P1), hlavicky: { 'Content-Length': '5000' } })).stav, 413);
  });

  it('prázdne telo, viac riadkov, zlé UTF-8 a JSON sú 400 a nič sa neuloží', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const zle = ['', '\n', `${oh1(P1)}\n`, `${oh1(P1)}\n${oh1(P1)}`, `${oh1(P1)}\r\n`, '{"message":"x"}', `${oh1(P1)}<script>`, Uint8Array.of(0xff, 0xfe, 0xc3, 0x28), Uint8Array.of(0xed, 0xa0, 0x80)];
    for (const telo of zle) assert.equal((await r.posli(k, telo)).stav, 400);
    assert.equal((await r.ziadaj(`/${TEMA}`, { kluc: k.kluc, metoda: 'POST' })).stav, 400, 'bez tela');
    assert.equal(r.db.pocet('spravy'), 0);
  });
});

describe('zahltenie', () => {
  it('neznámy kľúč stojí jedno čítanie databázy a zlý tvar kľúča ani jedno', async () => {
    const r = new Rele();
    await r.krabicka(P1);
    r.db.prikazov = 0;
    await Promise.all(Array.from({ length: 50 }, () => r.ziadaj(`/${TEMA}`, { kluc: 'x'.repeat(43), telo: oh1(P1) })));
    await Promise.all(Array.from({ length: 50 }, () => r.ziadaj(`/${TEMA}/json?poll=1`, { kluc: novyKluc() })));
    assert.equal(r.db.prikazov, 0);
    await Promise.all(Array.from({ length: 50 }, () => r.ziadaj(`/${TEMA}`, { kluc: novyKluc(), telo: oh1(P1) })));
    assert.equal(r.db.prikazov, 50);
  });

  it('ukradnutý kľúč jednej krabičky zaplní len jej denný limit', async () => {
    const r = new Rele();
    const k1 = await r.krabicka(P1);
    const k2 = await r.krabicka(P2);
    await Promise.all(Array.from({ length: 300 }, () => r.posli(k1, oh1(P1))));
    assert.equal(r.db.pocet('spravy'), 60);
    assert.equal((await r.posli(k2, oh1(P2))).stav, 200);
  });
});

describe('vkladanie SQL', () => {
  it('tému, since ani údaje krabičky databáza nikdy nevidí ako príkaz', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    await r.posli(k, oh1(P1));
    const zle = "x' OR '1'='1'; DROP TABLE spravy; --";
    await r.citaj(encodeURIComponent(zle));
    await r.ziadaj(`/${encodeURIComponent(zle)}/json?poll=1`, { kluc: r.citaci });
    for (const pole of ['pseudonym', 'odtlacok', 'tema']) {
      const telo = { pseudonym: P2, odtlacok: 'b'.repeat(64), tema: TEMA, [pole]: zle };
      assert.equal((await r.sprava('/_krabicky', telo)).stav, 400, pole);
    }
    assert.equal(idcka(await r.citaj('all')).length, 1);
  });
});

describe('poruchy a nastavenia', () => {
  it('porucha databázy je 503 bez podrobností a do záznamu ide len kód', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    r.db.porucha = new Error(`D1_ERROR: tajny text ${TEMA} ${P1}`);
    zaznamy.length = 0;
    for (const o of [await r.posli(k, oh1(P1)), await r.citaj('all'), await r.ziadaj('/_stav', { kluc: r.citaci })]) {
      assert.equal(o.stav, 503);
      assert.equal(o.telo, '{"chyba":"nedostupne"}\n');
    }
    await assert.rejects(upratuj(r.db, POLUDNIE), { message: 'mazanie_zlyhalo' });
    assert.deepEqual(zaznamy, [['vynimka'], ['vynimka'], ['vynimka'], ['mazanie_zlyhalo']]);
  });

  it('bez platných tajomstiev je každá obsluha 503 a databázy sa nikto nedotkne', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const dobre = r.prostredie;
    for (const prostredie of [{}, { ...dobre, CITACI_KLUC: undefined }, { ...dobre, REGISTRACNY_KLUC: 'kratky' }, { ...dobre, LIMIT_SPRAV_DEN: '0' }]) {
      r.prostredie = prostredie;
      r.db.prikazov = 0;
      for (const o of [await r.posli(k, oh1(P1)), await r.citaj('all'), await r.ziadaj('/_stav', { kluc: r.citaci }), await r.sprava('/_krabicky/vypni', { pseudonym: P1 })]) {
        assert.equal(o.stav, 503);
      }
      assert.equal(r.db.prikazov, 0);
    }
  });

  it('každá odpoveď má bezpečnostné hlavičky, nie je HTML a nemá CORS', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const cors = { Origin: 'https://zla.example', 'Access-Control-Request-Method': 'POST' };
    const odpovede = [
      await r.posli(k, oh1(P1)),
      await r.citaj('all'),
      await r.ziadaj('/_stav', { kluc: r.citaci }),
      await r.ziadaj('/', { hlavicky: cors }),
      await r.ziadaj(`/${TEMA}`, { metoda: 'OPTIONS', hlavicky: cors }),
      await r.posli(k, 'x'),
      await r.posli(k, 'x'.repeat(5000)),
    ];
    r.prostredie = {};
    odpovede.push(await r.citaj('all'));
    assert.deepEqual(odpovede.map((o) => o.stav), [200, 200, 200, 404, 405, 400, 413, 503]);
    const hlavicky = new Map(HLAVICKY);
    assert.equal(hlavicky.get('Cache-Control'), 'no-store');
    assert.equal(hlavicky.get('X-Content-Type-Options'), 'nosniff');
    assert.match(hlavicky.get('Content-Security-Policy') ?? '', /^default-src 'none';.*frame-ancestors 'none'; sandbox$/);
    for (const o of odpovede) {
      for (const [meno, hodnota] of HLAVICKY) assert.equal(o.hlavicky.get(meno), hodnota);
      assert.match(o.hlavicky.get('Content-Type') ?? '', /^application\/(x-ndjson|json); charset=utf-8$/);
      assert.deepEqual([...o.hlavicky.keys()].filter((h) => h.startsWith('access-control')), []);
    }
  });

  it('do záznamu ide vždy jediný kód z malých písmen – nikdy téma, pseudonym, kľúč ani obsah', async () => {
    zaznamy.length = 0;
    const r = new Rele({ LIMIT_SPRAV_DEN: '1', SAMOREGISTRACIA: 'ano' });
    const k = await r.krabicka(P1);
    const s = oh1(P1);
    for (const telo of [s, s, oh1(P1), oh1(P2), 'x', 'x'.repeat(5000)]) await r.posli(k, telo);
    await r.ziadaj(`/${TEMA}`, { kluc: novyKluc(), telo: oh1(P2) });
    await r.sprava('/_krabicky', { pseudonym: P1, odtlacok: odtlacokKluca(novyKluc()), tema: TEMA, vymenit: true });
    for (const c of ['vypni', 'zapni', 'zmaz']) await r.sprava(`/_krabicky/${c}`, { pseudonym: P1 });
    await r.citaj('all');
    await upratuj(r.db, POLUDNIE);
    r.prostredie = {};
    await r.citaj('all');
    assert.ok(new Set(zaznamy.flat()).size >= 12, zaznamy.flat().join());
    for (const z of zaznamy) {
      assert.equal(z.length, 1);
      assert.match(String(z[0]), /^[a-z_]{1,30}$/);
    }
  });
});
