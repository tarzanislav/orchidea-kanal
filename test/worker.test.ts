// Integračné testy skutočného Workera v lokálnom workerd cez Wrangler: produkčný wrangler.jsonc, skutočné D1 (lokálne)
// a migrácie. Nič sa nesťahuje zo siete a nič sa nenasadzuje. Overujú aj počty zapísaných riadkov z tabuľky v README.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';
import { HLAVICKY } from '../src/odpovede.ts';
import { rozoberPoll } from './support/orchidea.ts';
import { RELE, TEMA, idZ, idcka, novyKluc, odtlacokKluca, oh1, oh2 } from './support/rele.ts';
import type { Odpoved, Ziadost } from './support/rele.ts';

process.env['CLOUDFLARE_CF_FETCH_ENABLED'] = 'false';
process.env['WRANGLER_SEND_METRICS'] = 'false';

const root = fileURLToPath(new URL('..', import.meta.url));
const citaci = novyKluc();
const registracny = novyKluc();
const secrets = { CITACI_KLUC: citaci, REGISTRACNY_KLUC: registracny };
const harness = createTestHarness({ root, workers: [{ configPath: './wrangler.jsonc', secrets, vars: { LIMIT_SPRAV_DEN: '20' } }] });

interface Meta {
  readonly rows_read: number;
  readonly rows_written: number;
}
interface D1 {
  prepare(sql: string): { bind(...h: unknown[]): { run(): Promise<{ meta: Meta; results: Record<string, unknown>[] }> } };
}
const databaza = async (): Promise<D1> => (await harness.getWorker<{ DB: D1 }>().getEnv()).DB;

async function ziadaj(cesta: string, z: Ziadost = {}): Promise<Odpoved> {
  const headers = { ...(z.kluc === undefined ? {} : { Authorization: `Bearer ${z.kluc}` }), ...z.hlavicky };
  const init = { method: z.metoda ?? (z.telo === undefined ? 'GET' : 'POST'), headers, ...(z.telo === undefined ? {} : { body: z.telo as string }) };
  const r = await harness.fetch(`${RELE}${cesta}`, init);
  return { stav: r.status, hlavicky: r.headers as unknown as Headers, telo: await r.text() };
}

async function krabicka(pseudonym: string): Promise<string> {
  const kluc = novyKluc();
  const telo = JSON.stringify({ pseudonym, odtlacok: odtlacokKluca(kluc), tema: TEMA });
  const o = await ziadaj('/_krabicky', { kluc: registracny, telo });
  assert.equal(o.stav, 200, o.telo);
  return kluc;
}

before(async () => {
  await harness.listen();
  await harness.getWorker().applyD1Migrations('DB');
});
after(async () => {
  await harness.close();
});

describe('relé vo workerd so skutočným D1', () => {
  const P1 = '0123456789abcdef';
  const P2 = 'fedcba9876543210';

  it('krabička pošle, server zberača prečíta, opakovanie vráti pôvodné id', async () => {
    const kluc = await krabicka(P1);
    const spravy = [oh1(P1, 2900), oh2(P1), oh1(P1)];
    const ids: string[] = [];
    for (const telo of spravy) {
      const o = await ziadaj(`/${TEMA}`, { kluc, telo });
      assert.equal(o.stav, 200, o.telo);
      ids.push(idZ(o));
    }
    assert.equal(idZ(await ziadaj(`/${TEMA}`, { kluc, telo: spravy[0] ?? '' })), ids[0]);
    const o = await ziadaj(`/${TEMA}/json?poll=1&since=all`, { kluc: citaci });
    assert.equal(o.stav, 200);
    assert.deepEqual(rozoberPoll(o.telo, TEMA).map((p) => p.sprava), spravy);
    assert.deepEqual(idcka(await ziadaj(`/${TEMA}/json?poll=1&since=${ids[0]}`, { kluc: citaci })), ids.slice(1));
    assert.deepEqual(idcka(await ziadaj(`/${TEMA}/json?poll=1&since=wze9zgqK41`, { kluc: citaci })), ids);
    for (const [meno, hodnota] of HLAVICKY) assert.equal(o.hlavicky.get(meno), hodnota, meno);
    assert.equal(o.hlavicky.get('Content-Type'), 'application/x-ndjson; charset=utf-8');
  });

  it('súbežné zápisy neprekročia denný limit a nič prijaté sa nestratí', async () => {
    const kluc = await krabicka(P2);
    const o = await Promise.all(Array.from({ length: 50 }, () => ziadaj(`/${TEMA}`, { kluc, telo: oh1(P2) })));
    const ulozene = o.filter((x) => x.stav === 200);
    assert.equal(ulozene.length, 20);
    assert.equal(o.filter((x) => x.stav === 429).length, 30);
    const vsetky = new Set(idcka(await ziadaj(`/${TEMA}/json?poll=1&since=all`, { kluc: citaci })));
    assert.ok(ulozene.every((x) => vsetky.has(idZ(x))));
    const stav = JSON.parse((await ziadaj('/_stav', { kluc: citaci })).telo) as { krabicky: { pseudonym: string; sprav_dnes: number }[] };
    assert.deepEqual(stav.krabicky.map((k) => [k.pseudonym, k.sprav_dnes]), [[P1, 3], [P2, 20]]);
  });

  it('bez kľúča, s cudzím kľúčom a na neznámej adrese je tá istá 404; priveľké telo 413', async () => {
    const kluc = novyKluc();
    const o = [
      await ziadaj('/'),
      await ziadaj(`/${TEMA}`, { telo: oh1(P1) }),
      await ziadaj(`/${TEMA}`, { kluc, telo: oh1(P1) }),
      await ziadaj(`/${TEMA}/json?poll=1`, { kluc }),
      await ziadaj('/_stav', { kluc: registracny }),
    ];
    assert.deepEqual([...new Set(o.map((x) => `${x.stav} ${x.telo}`))], ['404 {"chyba":"nenajdene"}\n']);
    const novy = await krabicka('00000000000000aa');
    assert.equal((await ziadaj(`/${TEMA}`, { kluc: novy, telo: 'x'.repeat(200_000) })).stav, 413);
    assert.equal((await ziadaj(`/${TEMA}`, { kluc: novy, telo: 'x' })).stav, 400);
  });

  it('uloženie správy zapíše 3 riadky D1 a zmazanie najviac 3 – s tým ráta tabuľka spotreby v README', async () => {
    const db = await databaza();
    const vloz = db.prepare('INSERT INTO spravy (poradie, tema, krabicka, odtlacok, sprava) VALUES (?1, ?2, ?3, ?4, ?5)');
    assert.equal((await vloz.bind(5, TEMA, P1, 'c'.repeat(64), 'x').run()).meta.rows_written, 3);
    assert.ok((await db.prepare('DELETE FROM spravy WHERE poradie = ?1').bind(5).run()).meta.rows_written <= 3);
    const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
    for (const [krabiciek, zapisov] of [['1', '360'], ['10', '3 600'], ['100', '36 000']]) {
      assert.match(readme, new RegExp(`^\\| ${krabiciek} \\| 60 \\| [\\d ]+ \\| ${zapisov} \\|`, 'm'));
    }
  });

  it('denný plánovač zmaže správy staršie ako 30 dní', async () => {
    const db = await databaza();
    const vloz = db.prepare('INSERT INTO spravy (poradie, tema, krabicka, odtlacok, sprava) VALUES (?1, ?2, ?3, ?4, ?5)');
    for (let i = 1; i <= 3; i++) await vloz.bind(i, TEMA, P1, 'd'.repeat(64), 'x').run();
    const vysledok = await harness.getWorker().scheduled({ cron: '17 3 * * *', scheduledTime: new Date() });
    assert.equal(vysledok.outcome, 'ok');
    const { results } = await db.prepare('SELECT COUNT(*) AS n FROM spravy WHERE poradie <= ?1').bind(3).run();
    assert.equal(results[0]?.['n'], 0);
  });

  it('keď beh plánovača všetko nestihne zmazať, skončí ako neúspešný a ďalší to dokončí', async () => {
    const db = await databaza();
    const vloz = db.prepare(
      `WITH RECURSIVE rad (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM rad WHERE i < 10001)
       INSERT INTO spravy (poradie, tema, krabicka, odtlacok, sprava) SELECT i, ?1, ?2, ?3, 'x' FROM rad`,
    );
    await vloz.bind(TEMA, P1, 'e'.repeat(64)).run();
    const beh = () => harness.getWorker().scheduled({ cron: '17 3 * * *', scheduledTime: new Date() });
    assert.equal((await beh()).outcome, 'exception');
    assert.equal((await beh()).outcome, 'ok');
  });

  it('zmaže len vypnutú krabičku bez správ', async () => {
    const pseudonym = '00000000000000bb';
    await krabicka(pseudonym);
    const volaj = async (co: string, p: string): Promise<number> => (await ziadaj(`/_krabicky/${co}`, { kluc: registracny, telo: JSON.stringify({ pseudonym: p }) })).stav;
    assert.equal(await volaj('zmaz', pseudonym), 409);
    assert.deepEqual([await volaj('vypni', pseudonym), await volaj('zmaz', pseudonym), await volaj('zmaz', pseudonym)], [200, 200, 404]);
    assert.deepEqual([await volaj('vypni', P1), await volaj('zmaz', P1)], [200, 409], 'P1 má správy');
  });

  it('do záznamu Workera ide len kód udalosti', () => {
    const zaznam = harness.getLogs().map((z) => z.message.trim());
    assert.ok(zaznam.includes('sprava_ulozena'), zaznam.slice(0, 5).join());
    for (const riadok of zaznam) assert.match(riadok, /^[a-z_]{1,30}$/);
  });

  it('bez tajomstiev vráti 503', async () => {
    await harness.update({ root, workers: [{ configPath: './wrangler.jsonc' }] });
    assert.equal((await ziadaj('/_stav', { kluc: citaci })).stav, 503);
    assert.equal((await ziadaj(`/${TEMA}`, { kluc: citaci, telo: oh1(P1) })).stav, 503);
  });
});
