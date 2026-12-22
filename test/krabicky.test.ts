// Správa krabičiek vlastníkom, prehľad stavu a samoregistrácia.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEN_MS, NAJVIAC_KRABICIEK } from '../src/databaza.ts';
import { upratuj } from '../src/obsluha.ts';
import { POLUDNIE, Rele, TEMA, idcka, novyKluc, odtlacokKluca, oh1, zaznamy } from './support/rele.ts';

const P1 = '0123456789abcdef';
const P2 = 'fedcba9876543210';
const vysledok = (telo: string): unknown => (JSON.parse(telo) as Record<string, unknown>)['vysledok'];
const kodChyby = (telo: string): unknown => (JSON.parse(telo) as Record<string, unknown>)['chyba'];

describe('zápis krabičky', () => {
  it('opakovaný zápis s tými istými údajmi je bez chyby a nič nezmení', async () => {
    const r = new Rele();
    const udaje = { pseudonym: P1, odtlacok: odtlacokKluca(novyKluc()), tema: TEMA };
    assert.equal(vysledok((await r.sprava('/_krabicky', udaje)).telo), 'zapisana');
    for (const u of [udaje, { ...udaje, vymenit: true }]) {
      const o = await r.sprava('/_krabicky', u);
      assert.equal(o.stav, 200);
      assert.equal(vysledok(o.telo), 'bez_zmeny');
    }
    assert.equal(r.db.pocet('krabicky'), 1);
  });

  it('súbežný zápis tej istej krabičky vytvorí jednu', async () => {
    const r = new Rele();
    const udaje = { pseudonym: P1, odtlacok: odtlacokKluca(novyKluc()), tema: TEMA };
    const o = await Promise.all(Array.from({ length: 10 }, () => r.sprava('/_krabicky', udaje)));
    assert.ok(o.every((x) => x.stav === 200));
    assert.equal(o.filter((x) => vysledok(x.telo) === 'zapisana').length, 1);
  });

  it('iný kľúč existujúcej krabičky zmení len výslovné „vymenit“; starý kľúč potom neplatí, správy ostanú', async () => {
    const r = new Rele();
    const stara = await r.krabicka(P1);
    await r.posli(stara, oh1(P1));
    const nova = { ...stara, kluc: novyKluc() };
    const udaje = { pseudonym: P1, odtlacok: odtlacokKluca(nova.kluc), tema: TEMA };
    const bez = await r.sprava('/_krabicky', udaje);
    assert.deepEqual([bez.stav, kodChyby(bez.telo)], [409, 'krabicka_ma_ine_udaje']);
    assert.equal((await r.posli(nova, oh1(P1))).stav, 404);
    assert.equal(vysledok((await r.sprava('/_krabicky', { ...udaje, vymenit: true })).telo), 'vymenena');
    assert.equal((await r.posli(stara, oh1(P1))).stav, 404);
    assert.equal((await r.posli(nova, oh1(P1))).stav, 200);
    assert.equal(idcka(await r.citaj('all')).length, 2);
  });

  it('výmena kľúča vypnutú krabičku nezapne', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    await r.sprava('/_krabicky/vypni', { pseudonym: P1 });
    const nova = { ...k, kluc: novyKluc() };
    await r.sprava('/_krabicky', { pseudonym: P1, odtlacok: odtlacokKluca(nova.kluc), tema: TEMA, vymenit: true });
    assert.equal((await r.posli(nova, oh1(P1))).stav, 404);
  });

  it('jeden kľúč nemôžu mať dve krabičky a kľúč krabičky nesmie byť čítací ani registračný', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const o = await r.sprava('/_krabicky', { pseudonym: P2, odtlacok: odtlacokKluca(k.kluc), tema: TEMA });
    assert.deepEqual([o.stav, kodChyby(o.telo)], [409, 'kluc_ma_ina_krabicka']);
    for (const kluc of [r.citaci, r.registracny]) {
      assert.equal((await r.sprava('/_krabicky', { pseudonym: P2, odtlacok: odtlacokKluca(kluc), tema: TEMA })).stav, 400);
    }
    assert.equal(r.db.pocet('krabicky'), 1);
  });

  it('neúplné, cudzie, priveľké a pokazené údaje sú 400', async () => {
    const r = new Rele();
    const dobre = { pseudonym: P1, odtlacok: 'a'.repeat(64), tema: TEMA };
    const zle: unknown[] = [
      {},
      [],
      null,
      'text',
      { ...dobre, tema: undefined },
      { ...dobre, pseudonym: 5 },
      { ...dobre, pseudonym: P1.toUpperCase() },
      { ...dobre, odtlacok: 'A'.repeat(64) },
      { ...dobre, odtlacok: 'a'.repeat(63) },
      { ...dobre, tema: 'kratka' },
      { ...dobre, vymenit: 'ano' },
      { ...dobre, zapnuta: true },
      { ...dobre, pseudonym: 'x'.repeat(2000) },
    ];
    for (const telo of zle) assert.equal((await r.sprava('/_krabicky', telo)).stav, 400, JSON.stringify(telo).slice(0, 80));
    for (const telo of ['', '{', '\uFEFF{}', Uint8Array.of(0x22, 0xff, 0x22)]) assert.equal((await r.ziadaj('/_krabicky', { kluc: r.registracny, telo })).stav, 400);
    assert.equal(r.db.pocet('krabicky'), 0);
  });

  it('strop krabičiek platí', async () => {
    const r = new Rele();
    const vloz = r.db.sqlite.prepare('INSERT INTO krabicky (pseudonym, odtlacok, tema, zapisana) VALUES (?, ?, ?, 1)');
    for (let i = 0; i < NAJVIAC_KRABICIEK; i++) vloz.run(i.toString(16).padStart(16, '0'), i.toString(16).padStart(64, '0'), TEMA);
    const o = await r.sprava('/_krabicky', { pseudonym: P2, odtlacok: 'b'.repeat(64), tema: TEMA });
    assert.deepEqual([o.stav, kodChyby(o.telo)], [409, 'plno']);
  });
});

describe('vypnutie, zapnutie a stav', () => {
  it('prepínanie sa dá opakovať; neznáma krabička je 404 a zlé údaje 400', async () => {
    const r = new Rele();
    await r.krabicka(P1);
    for (const c of ['vypni', 'vypni', 'zapni', 'zapni']) assert.equal((await r.sprava(`/_krabicky/${c}`, { pseudonym: P1 })).stav, 200);
    const o = await r.sprava('/_krabicky/vypni', { pseudonym: P2 });
    assert.deepEqual([o.stav, kodChyby(o.telo)], [404, 'neznama_krabicka']);
    for (const telo of [{}, { pseudonym: 'x' }, { pseudonym: P1, navyse: 1 }]) assert.equal((await r.sprava('/_krabicky/vypni', telo)).stav, 400);
  });

  it('stav ukáže pseudonym, čas poslednej správy a počty – nie obsah, tému ani odtlačok kľúča', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    await r.krabicka(P2);
    const sprava = oh1(P1);
    await r.posli(k, sprava);
    r.cas = POLUDNIE + DEN_MS;
    await r.posli(k, oh1(P1));
    await r.sprava('/_krabicky/vypni', { pseudonym: P2 });
    const o = await r.ziadaj('/_stav', { kluc: r.citaci });
    const s = POLUDNIE / 1000;
    assert.deepEqual(JSON.parse(o.telo), {
      cas: s + 86_400,
      limit_den: 60,
      samoregistracia: false,
      krabicky: [
        { pseudonym: P1, stav: 'zapnuta', zapisala_sa_sama: false, zapisana: s, posledna_sprava: s + 86_400, sprav_dnes: 1, sprav_ulozenych: 2 },
        { pseudonym: P2, stav: 'vypnuta', zapisala_sa_sama: false, zapisana: s, posledna_sprava: null, sprav_dnes: 0, sprav_ulozenych: 0 },
      ],
    });
    for (const tajne of [TEMA, k.kluc, odtlacokKluca(k.kluc), sprava.split(' ')[2] ?? '']) assert.ok(!o.telo.includes(tajne));
  });
});

describe('zmazanie krabičky', () => {
  const zmaz = async (r: Rele, pseudonym: string): Promise<unknown[]> => {
    const o = await r.sprava('/_krabicky/zmaz', { pseudonym });
    return [o.stav, o.stav === 200 ? vysledok(o.telo) : kodChyby(o.telo)];
  };

  it('zmaže len vypnutú krabičku bez správ; zapnutá a krabička so správami ostanú', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    await r.krabicka(P2);
    assert.deepEqual(await zmaz(r, P1), [409, 'krabicka_je_zapnuta']);
    await r.posli(k, oh1(P1));
    await r.sprava('/_krabicky/vypni', { pseudonym: P1 });
    assert.deepEqual(await zmaz(r, P1), [409, 'krabicka_ma_spravy']);
    assert.equal(r.db.pocet('krabicky'), 2);
    assert.equal(idcka(await r.citaj('all')).length, 1, 'správa ostala');
    r.cas += 31 * DEN_MS;
    await upratuj(r.db, r.cas);
    zaznamy.length = 0;
    assert.deepEqual(await zmaz(r, P1), [200, 'zmazana']);
    assert.deepEqual(zaznamy, [['krabicka_zmazana']]);
    assert.deepEqual(await zmaz(r, P1), [404, 'neznama_krabicka']);
    assert.equal((await r.posli(k, oh1(P1))).stav, 404);
    assert.equal(r.db.pocet('krabicky'), 1, 'druhá krabička ostala');
  });

  it('po zmazaní je pseudonym aj kľúč voľný', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    await r.sprava('/_krabicky/vypni', { pseudonym: P1 });
    await zmaz(r, P1);
    assert.equal((await r.sprava('/_krabicky', { pseudonym: P2, odtlacok: odtlacokKluca(k.kluc), tema: TEMA })).stav, 200);
    await r.krabicka(P1);
  });

  it('zlé údaje sú 400 a nič nezmažú', async () => {
    const r = new Rele();
    await r.krabicka(P1);
    await r.sprava('/_krabicky/vypni', { pseudonym: P1 });
    for (const telo of [{}, null, { pseudonym: 'x' }, { pseudonym: P1, navyse: 1 }, { pseudonym: [P1] }]) assert.equal((await r.sprava('/_krabicky/zmaz', telo)).stav, 400);
    assert.equal(r.db.pocet('krabicky'), 1);
  });

  it('súbeh so zapnutím a odoslaním: prijatá správa nikdy neostane bez krabičky', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    await r.sprava('/_krabicky/vypni', { pseudonym: P1 });
    const [, , ...spravy] = await Promise.all([
      r.sprava('/_krabicky/zapni', { pseudonym: P1 }),
      r.sprava('/_krabicky/zmaz', { pseudonym: P1 }),
      ...Array.from({ length: 10 }, () => r.posli(k, oh1(P1))),
    ]);
    const prijate = spravy.filter((o) => o.stav === 200).length;
    assert.equal(r.db.pocet('spravy'), prijate);
    assert.ok(prijate === 0 || r.db.pocet('krabicky') === 1);
  });

  it('postup z README: nový pseudonym s tým istým kľúčom cez náhradný odtlačok, staré správy ostanú na čítanie', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    await r.posli(k, oh1(P1));
    await r.sprava('/_krabicky/vypni', { pseudonym: P1 });
    const nova = { pseudonym: P2, odtlacok: odtlacokKluca(k.kluc), tema: TEMA };
    assert.equal(kodChyby((await r.sprava('/_krabicky', nova)).telo), 'kluc_ma_ina_krabicka');
    const nahradny = { pseudonym: P1, odtlacok: odtlacokKluca(novyKluc()), tema: TEMA, vymenit: true };
    assert.equal(vysledok((await r.sprava('/_krabicky', nahradny)).telo), 'vymenena');
    assert.equal(vysledok((await r.sprava('/_krabicky', nova)).telo), 'zapisana');
    assert.equal((await r.posli({ ...k, pseudonym: P2 }, oh1(P2))).stav, 200);
    assert.equal((await r.posli(k, oh1(P1))).stav, 403, 'starý pseudonym už nejde');
    assert.equal(idcka(await r.citaj('all')).length, 2);
  });
});

describe('samoregistrácia', () => {
  const neznama = (r: Rele, pseudonym: string, tema = TEMA, kluc = novyKluc()) => r.ziadaj(`/${tema}`, { kluc, telo: oh1(pseudonym) });
  const p = (i: number): string => i.toString(16).padStart(16, '0');

  it('predvolene vypnutá: neznáma krabička je 404', async () => {
    const r = new Rele();
    await r.krabicka(P1);
    assert.equal((await neznama(r, P2)).stav, 404);
    assert.equal(r.db.pocet('krabicky'), 1);
  });

  it('zapnutá pustí najviac 3 nové za deň, aj pri súbehu; zapísané fungujú ďalej', async () => {
    const r = new Rele({ SAMOREGISTRACIA: 'ano' });
    await r.krabicka(P1);
    const kluce = Array.from({ length: 12 }, novyKluc);
    const stavy = (await Promise.all(kluce.map((k, i) => neznama(r, p(i), TEMA, k)))).map((o) => o.stav);
    assert.equal(stavy.filter((s) => s === 200).length, 3);
    assert.equal(stavy.filter((s) => s === 404).length, 9);
    const i = stavy.indexOf(200);
    assert.equal((await neznama(r, p(i), TEMA, kluce[i])).stav, 200);
    r.cas += DEN_MS;
    assert.equal((await neznama(r, p(100))).stav, 200, 'ďalší deň znova');
    const stav = JSON.parse((await r.ziadaj('/_stav', { kluc: r.citaci })).telo) as { krabicky: { zapisala_sa_sama: boolean }[] };
    assert.equal(stav.krabicky.filter((k) => k.zapisala_sa_sama).length, 4);
  });

  it('dve prvé správy tej istej novej krabičky naraz prejdú obe', async () => {
    const r = new Rele({ SAMOREGISTRACIA: 'ano' });
    await r.krabicka(P1);
    const kluc = novyKluc();
    const o = await Promise.all([neznama(r, P2, TEMA, kluc), neznama(r, P2, TEMA, kluc)]);
    assert.deepEqual(o.map((x) => x.stav), [200, 200]);
    assert.equal(r.db.pocet('krabicky'), 2);
  });

  it('čítacím ani registračným kľúčom sa krabička zapísať nedá', async () => {
    const r = new Rele({ SAMOREGISTRACIA: 'ano' });
    await r.krabicka(P1);
    for (const kluc of [r.citaci, r.registracny]) assert.equal((await neznama(r, P2, TEMA, kluc)).stav, 404);
    assert.equal(r.db.pocet('krabicky'), 1);
    assert.equal(r.db.pocet('spravy'), 0);
    assert.equal((await neznama(r, P2)).stav, 200, 'vlastným kľúčom áno');
  });

  it('nedá sa ňou prevziať pseudonym, založiť nová téma ani obísť vypnutie', async () => {
    const r = new Rele({ SAMOREGISTRACIA: 'ano' });
    const k = await r.krabicka(P1);
    assert.equal((await neznama(r, P1)).stav, 404, 'obsadený pseudonym');
    assert.equal((await neznama(r, P2, `${TEMA}-nova`)).stav, 404, 'nová téma');
    assert.equal((await r.ziadaj(`/${TEMA}`, { kluc: novyKluc(), telo: 'smeti' })).stav, 404);
    assert.equal((await r.ziadaj(`/${TEMA}`, { kluc: novyKluc(), telo: 'x'.repeat(5000) })).stav, 404);
    await r.sprava('/_krabicky/vypni', { pseudonym: P1 });
    assert.equal((await r.posli(k, oh1(P1))).stav, 404, 'vypnutá ostáva vypnutá');
    assert.equal((await neznama(r, P2)).stav, 404, 'na téme už nie je zapnutá krabička vlastníka');
    assert.equal(r.db.pocet('krabicky'), 1);
  });
});
