// Cesta správy: krabička → relé → server zberača. Zmluva s Orchideou, limity, opakovanie, stránkovanie a mazanie.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEN_MS, NAJVIAC_RIADKOV } from '../src/databaza.ts';
import { upratuj } from '../src/obsluha.ts';
import { ServerZberaca, platneId, platnaTema, riadokSurovy, rozoberPoll, tvarSpravy, zRiadkuSuroveho } from './support/orchidea.ts';
import { POLUDNIE, RELE, Rele, TEMA, idZ, idcka, odtlacokKluca, oh1, oh2, zaznamy } from './support/rele.ts';
import type { Krabicka, Odpoved } from './support/rele.ts';

const P1 = '0123456789abcdef';
const P2 = 'fedcba9876543210';

/** Poll cez prepis klienta Orchidey: presne adresa, ktorú skladá Rust, stav musí byť 200. */
const zberac = (r: Rele, tema = TEMA): ServerZberaca =>
  new ServerZberaca(RELE, tema, async (adresa) => {
    const o = await r.ziadaj(adresa, { kluc: r.citaci });
    assert.equal(o.stav, 200);
    return o.telo;
  });

describe('zmluva s Orchideou', () => {
  it('odoslanie vráti presne 200 a JSON ako ntfy, kratší než 16 KiB', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const sprava = oh1(P1, 2900);
    const o = await r.posli(k, sprava);
    assert.equal(o.stav, 200);
    assert.ok(o.telo.length < 16 * 1024, 'krabička číta najviac 16 KiB');
    const [prijata, ...navyse] = rozoberPoll(o.telo, TEMA);
    assert.deepEqual(prijata, { id: idZ(o), cas: POLUDNIE / 1000, sprava });
    assert.equal(navyse.length, 0);
    assert.deepEqual(Object.keys(JSON.parse(o.telo) as object), ['id', 'time', 'event', 'topic', 'message']);
  });

  it('hlavičky krabičky (Content-Type, X-Firebase) nevadia', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const o = await r.ziadaj(`/${TEMA}`, { kluc: k.kluc, telo: oh1(P1), hlavicky: { 'Content-Type': 'text/plain', 'X-Firebase': 'no' } });
    assert.equal(o.stav, 200);
  });

  it('server zberača prečíta všetky správy, uloží ich a ďalej pýta len nové', async () => {
    const r = new Rele();
    const k1 = await r.krabicka(P1);
    const k2 = await r.krabicka(P2);
    const z = zberac(r);
    assert.equal(await z.kolo(), 0, 'prázdna téma je platná prázdna odpoveď');
    const spravy = [oh1(P1), oh1(P2, 2900), oh1(P1, 1)];
    for (const [i, s] of spravy.entries()) assert.equal((await r.posli(i === 1 ? k2 : k1, s)).stav, 200);
    assert.equal(await z.kolo(), 3);
    assert.deepEqual([...z.ulozene.values()].map((p) => p.sprava), spravy);
    for (const p of z.ulozene.values()) {
      assert.ok(platneId(p.id));
      assert.ok(tvarSpravy(p.sprava), 'zberač ju nezahodí ako smeti');
      assert.deepEqual(zRiadkuSuroveho(riadokSurovy(p)), p);
    }
    assert.equal(await z.kolo(), 0);
    r.cas += 1000;
    await r.posli(k1, oh1(P1));
    assert.equal(await z.kolo(), 1);
    assert.ok(platnaTema(TEMA));
  });

  it('OH2 prejde bez zmeny znaku', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const sprava = oh2(P1, 500);
    await r.posli(k, sprava);
    assert.equal(rozoberPoll((await r.citaj('all')).telo, TEMA)[0]?.sprava, sprava);
  });
});

describe('čítanie', () => {
  it('stránkuje po 100 a ďalší dotaz s posledným id pokračuje bez straty a bez opakovania', async () => {
    const r = new Rele({ LIMIT_SPRAV_DEN: '999' });
    const k = await r.krabicka(P1);
    const poslane: string[] = [];
    for (let i = 0; i < 2 * NAJVIAC_RIADKOV + 7; i++) poslane.push(idZ(await r.posli(k, oh1(P1))));
    const z = zberac(r);
    assert.deepEqual([await z.kolo(), await z.kolo(), await z.kolo(), await z.kolo()], [NAJVIAC_RIADKOV, NAJVIAC_RIADKOV, 7, 0]);
    assert.deepEqual([...z.ulozene.keys()], poslane);
  });

  it('plná stránka najväčších správ je hlboko pod limitom klienta 4 MiB', async () => {
    const r = new Rele({ LIMIT_SPRAV_DEN: '999' });
    const tema = 'T'.repeat(64);
    const k = await r.krabicka(P1, tema);
    const hlava = `OH2 ${P1} `;
    for (let i = 0; i <= NAJVIAC_RIADKOV; i++) {
      const o = await r.posli(k, hlava + String(i).padStart(4096 - hlava.length, 'x'));
      assert.equal(o.stav, 200);
    }
    const o = await r.citaj('all', tema);
    assert.equal(idcka(o).length, NAJVIAC_RIADKOV);
    assert.ok(o.telo.length < 512 * 1024, `${o.telo.length} B`);
  });

  it('id rastú aj pri tej istej milisekunde a pri hodinách posunutých späť', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const ids: string[] = [];
    for (const posun of [0, 0, 0, -60_000, -1, 5]) {
      r.cas = POLUDNIE + posun;
      ids.push(idZ(await r.posli(k, oh1(P1))));
    }
    assert.deepEqual([...ids].sort(), ids);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(idcka(await r.citaj(ids[2] ?? '')), ids.slice(3));
  });

  it('since podľa času je vrátane; bez novších správ vráti nič, nie všetko', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const a = idZ(await r.posli(k, oh1(P1)));
    r.cas += 10_000;
    const b = idZ(await r.posli(k, oh1(P1)));
    const s = POLUDNIE / 1000;
    assert.deepEqual(idcka(await r.citaj(String(s))), [a, b]);
    assert.deepEqual(idcka(await r.citaj(String(s + 1))), [b]);
    assert.deepEqual(idcka(await r.citaj(String(s + 10))), [b]);
    assert.deepEqual(idcka(await r.citaj(String(s + 11))), []);
  });

  it('neznáme since – preklep, id z ntfy.sh, neexistujúce id, id inej témy – vráti všetko', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const ina = await r.krabicka(P2, `${TEMA}-ina`);
    const ids = [idZ(await r.posli(k, oh1(P1)))];
    r.cas += 5000;
    const cudzie = idZ(await r.posli(ina, oh1(P2)));
    r.cas += 5000;
    ids.push(idZ(await r.posli(k, oh1(P1))));
    const preklep = (ids[0] ?? '').replace(/.$/, '7');
    for (const since of ['all', 'wze9zgqK41', 'm99999999999999', preklep, cudzie, `${ids[0]}x`, '%00', 'm1%27%20OR%201=1--']) {
      assert.deepEqual(idcka(await r.citaj(since)), ids, since);
    }
    const bez = await r.ziadaj(`/${TEMA}/json?poll=1`, { kluc: r.citaci });
    assert.deepEqual(idcka(bez), ids, 'bez since');
    assert.deepEqual(idcka(await r.citaj(ids[0] ?? '')), ids.slice(1), 'známe id funguje');
  });

  it('po obnove databázy so starým id servera sa nič nestratí', async () => {
    const stare = new Rele();
    const id = idZ(await stare.posli(await stare.krabicka(P1), oh1(P1)));
    const nove = new Rele();
    nove.cas = POLUDNIE - 3_600_000;
    const ids = [idZ(await nove.posli(await nove.krabicka(P1), oh1(P1)))];
    assert.deepEqual(idcka(await nove.citaj(id)), ids);
  });

  it('bez poll=1 (trvalé spojenie) povie overenému klientovi 400', async () => {
    const r = new Rele();
    for (const cesta of [`/${TEMA}/json`, `/${TEMA}/json?poll=0`, `/${TEMA}/json?poll=true`]) {
      assert.equal((await r.ziadaj(cesta, { kluc: r.citaci })).stav, 400, cesta);
      assert.equal((await r.ziadaj(cesta)).stav, 404, cesta);
    }
  });
});

describe('opakované odoslanie', () => {
  it('tá istá správa do 24 h sa neuloží druhýkrát a vráti pôvodné id aj čas', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const sprava = oh1(P1);
    const prva = await r.posli(k, sprava);
    r.cas += DEN_MS - 1;
    const druha = await r.posli(k, sprava);
    assert.equal(druha.stav, 200);
    assert.equal(druha.telo, prva.telo);
    assert.equal(r.db.pocet('spravy'), 1);
    r.cas += 1;
    const tretia = await r.posli(k, sprava);
    assert.equal(tretia.stav, 200);
    assert.notEqual(idZ(tretia), idZ(prva));
    assert.equal(r.db.pocet('spravy'), 2);
  });

  it('nepočíta sa do limitu a prejde aj nad limitom', async () => {
    const r = new Rele({ LIMIT_SPRAV_DEN: '2' });
    const k = await r.krabicka(P1);
    const [a, b] = [oh1(P1), oh1(P1)];
    for (const s of [a, a, a, b, a, b]) assert.equal((await r.posli(k, s)).stav, 200);
    assert.equal((await r.posli(k, oh1(P1))).stav, 429);
    assert.equal((await r.posli(k, a)).stav, 200);
    assert.equal(r.db.pocet('spravy'), 2);
  });

  it('súbežné odoslanie tej istej správy uloží jednu a všetky odpovede majú jej id', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const sprava = oh1(P1);
    const o = await Promise.all(Array.from({ length: 20 }, () => r.posli(k, sprava)));
    assert.equal(r.db.pocet('spravy'), 1);
    assert.equal(new Set(o.map((x) => x.telo)).size, 1);
    assert.ok(o.every((x) => x.stav === 200));
  });
});

describe('opakované odoslanie po zmene témy', () => {
  const presun = async (r: Rele, k: Krabicka, tema: string): Promise<Krabicka> => {
    const o = await r.sprava('/_krabicky', { pseudonym: k.pseudonym, odtlacok: odtlacokKluca(k.kluc), tema, vymenit: true });
    assert.equal(o.stav, 200, o.telo);
    return { ...k, tema };
  };

  it('tá istá správa sa v novej téme uloží a server ju tam prečíta', async () => {
    const r = new Rele();
    const stara = await r.krabicka(P1);
    const sprava = oh1(P1);
    const prva = await r.posli(stara, sprava);
    const nova = await presun(r, stara, `${TEMA}-nova`);
    const druha = await r.posli(nova, sprava);
    assert.equal(druha.stav, 200);
    assert.deepEqual(rozoberPoll((await r.citaj('all', nova.tema)).telo, nova.tema).map((p) => p.sprava), [sprava]);
    assert.notEqual(idZ(druha), idZ(prva));
    assert.equal(idZ(await r.posli(nova, sprava)), idZ(druha), 'v novej téme sa opakovanie zase rozpozná');
    assert.equal(r.db.pocet('spravy'), 2);
  });

  it('nad limitom sa správa zo starej témy nepotvrdí ako uložená v novej', async () => {
    const r = new Rele({ LIMIT_SPRAV_DEN: '1' });
    const stara = await r.krabicka(P1);
    const sprava = oh1(P1);
    assert.equal((await r.posli(stara, sprava)).stav, 200);
    assert.equal((await r.posli(await presun(r, stara, `${TEMA}-nova`), sprava)).stav, 429);
  });
});

describe('limity', () => {
  it('denný limit je na krabičku a o polnoci UTC sa začne znova', async () => {
    const r = new Rele();
    const k1 = await r.krabicka(P1);
    const k2 = await r.krabicka(P2);
    for (let i = 0; i < 60; i++) assert.equal((await r.posli(k1, oh1(P1))).stav, 200);
    const nad = await r.posli(k1, oh1(P1));
    assert.equal(nad.stav, 429);
    assert.equal(nad.hlavicky.get('Retry-After'), String(12 * 3600));
    assert.equal((await r.posli(k2, oh1(P2))).stav, 200, 'iná krabička limit nezdieľa');
    r.cas = POLUDNIE + DEN_MS / 2;
    assert.equal((await r.posli(k1, oh1(P1))).stav, 200);
    assert.equal(r.db.pocet('spravy'), 62);
  });

  it('súbežné zápisy limit neprekročia a žiadna prijatá správa sa nestratí', async () => {
    const r = new Rele({ LIMIT_SPRAV_DEN: '25' });
    const k = await r.krabicka(P1);
    const o = await Promise.all(Array.from({ length: 80 }, () => r.posli(k, oh1(P1))));
    const stavy = (s: number): Odpoved[] => o.filter((x) => x.stav === s);
    assert.equal(stavy(200).length, 25);
    assert.equal(stavy(429).length, 55);
    assert.deepEqual(idcka(await r.citaj('all')).sort(), stavy(200).map(idZ).sort());
  });
});

describe('mazanie po 30 dňoch', () => {
  const vloz = (r: Rele, poradie: number): void => {
    r.db.sqlite.prepare("INSERT INTO spravy VALUES (?, ?, ?, ?, 'x')").run(poradie, TEMA, P1, 'a'.repeat(64));
  };

  it('zmaže len správy staršie ako 30 dní, po dávkach', async () => {
    const r = new Rele();
    await r.krabicka(P1);
    const hranica = POLUDNIE - 30 * DEN_MS;
    for (let i = 1; i <= 1200; i++) vloz(r, hranica - i);
    vloz(r, hranica);
    vloz(r, POLUDNIE - 1);
    r.db.prikazov = 0;
    await upratuj(r.db, POLUDNIE);
    assert.equal(r.db.pocet('spravy'), 2);
    assert.equal(r.db.prikazov, 3, '500 + 500 + 200');
    assert.equal(r.db.pocet('krabicky'), 1, 'krabička ostáva');
  });

  it('jeden beh urobí najviac 20 dávok (limit dopytov) a skončí chybou; zvyšok dokončí ďalší', async () => {
    const r = new Rele();
    await r.krabicka(P1);
    r.db.sqlite.exec('BEGIN');
    for (let i = 1; i <= 10_100; i++) vloz(r, i);
    r.db.sqlite.exec('COMMIT');
    r.db.prikazov = 0;
    zaznamy.length = 0;
    await assert.rejects(upratuj(r.db, POLUDNIE), { message: 'mazanie_nedokoncene' });
    assert.deepEqual(zaznamy, [['mazanie_nedokoncene']]);
    assert.equal(r.db.prikazov, 20);
    assert.equal(r.db.pocet('spravy'), 100);
    await upratuj(r.db, POLUDNIE);
    assert.equal(r.db.pocet('spravy'), 0);
  });

  it('po zmazaní prečítanej správy starý since nič nevynechá', async () => {
    const r = new Rele();
    const k = await r.krabicka(P1);
    const stara = idZ(await r.posli(k, oh1(P1)));
    r.cas += 31 * DEN_MS;
    const nova = idZ(await r.posli(k, oh1(P1)));
    await upratuj(r.db, r.cas);
    assert.deepEqual(idcka(await r.citaj(stara)), [nova]);
  });
});
