# Orchidea – kanál hlásení (relé)

Malá služba na Cloudflare (Worker a databáza D1), cez ktorú krabičky Orchidey **mimo domácej siete** posielajú vlastníkovi šifrované hlásenia o chybách. Relé správu prijme, odloží a vydá ju domácemu serveru. **Obsah nečíta a nevie ho dešifrovať** – kľúč na dešifrovanie má len počítač vlastníka.

```text
krabička ──HTTPS POST──▶ toto relé ◀──HTTPS GET raz za 15 min── domáci server zberača ──▶ počítač vlastníka
 zašifruje                drží šifru 30 dní                       uloží šifru                 dešifruje
```

Je to hlavná cesta. Záložná je verejné `ntfy.sh`, preto má relé rovnaký tvar adries a odpovedí.

> **Stav:** pripravené na skúšku, zatiaľ nenasadené. Tvar správ OH2 je návrh, záväzný až po spoločnej kontrole.

## Čo vidí a nevidí prevádzkovateľ

| Vidí (v databáze D1) | Nevidí |
|---|---|
| pseudonym krabičky (16 náhodných znakov) | obsah hlásení – len šifru |
| tému, čas prijatia a dĺžku správy | kľúč krabičky – uložený je len jeho odtlačok SHA-256 |
| počty správ a či je krabička zapnutá | adresu IP – kód ju nečíta, neukladá ani nezapisuje |

**Cloudflare** ako poskytovateľ siete adresu IP, čas a cieľ každého spojenia technicky vidí, rovnako ako pri každej webovej službe. Trvalé záznamy (Workers Logs) sú vypnuté, lebo záznam požiadavky obsahuje adresu a s ňou aj tému. Kód vypisuje len kódy udalostí, napríklad `sprava_ulozena`; vidno ich iba naživo.

Správy sa po 30 dňoch mažú. Databáza je v jurisdikcii EÚ.

## Rozhranie

Každé volanie okrem neznámych adries potrebuje hlavičku `Authorization: Bearer <kľúč>`. Kľúč je vždy 32 náhodných bajtov ako base64url bez `=` (43 znakov). Sú tri druhy a nedajú sa zameniť:

| Kľúč | Kto ho má | Čo smie |
|---|---|---|
| kľúč krabičky | jedna krabička | písať do svojej témy pod svojím pseudonymom |
| čítací (`CITACI_KLUC`) | domáci server zberača | čítať správy a stav |
| registračný (`REGISTRACNY_KLUC`) | vlastník | zapísať, vypnúť, zapnúť a zmazať krabičku |

| Volanie | Kľúč | Čo robí |
|---|---|---|
| `POST /<téma>` | krabičky | Telo je jeden riadok ASCII bez nového riadka, najviac 4 096 B. Úspech je **presne 200** a JSON s poľami `id`, `time`, `event`, `topic`, `message`. |
| `GET /<téma>/json?poll=1&since=…` | čítací | Riadky JSON s tými istými piatimi poľami od najstaršej správy, najviac 100. `since` je posledné `id`, unixový čas alebo `all`. Neznáma hodnota znamená všetko. |
| `POST /_krabicky` | registračný | `{"pseudonym","odtlacok","tema"}`. Opakovanie s tými istými údajmi je bez chyby. Iný kľúč alebo tému zmení len `"vymenit":true`. |
| `POST /_krabicky/vypni`, `/_krabicky/zapni` | registračný | `{"pseudonym"}` |
| `POST /_krabicky/zmaz` | registračný | `{"pseudonym"}`. Zmaže len vypnutú krabičku bez uložených správ, inak 409. |
| `GET /_stav` | čítací | Krabičky: pseudonym, stav, čas poslednej správy, počty. |

**Tvar správy** (jediné miesto v kóde: `src/tvar.ts`):

- `OH1 <pseudonym> <telo>` – telo je štandardné base64 s doplnením `=`.
- `OH2 <pseudonym> <telo>` – telo je base64url bez `=`.
- Pseudonym je 16 malých šestnástkových znakov, téma 24 až 64 znakov `A–Z a–z 0–9 _ -`.

Relé kontroluje predponu, pseudonym, dĺžku a znaky. Telo nedekóduje.

**Čo znamenajú odpovede pre krabičku:**

| Stav | Význam | Čo má krabička urobiť |
|---|---|---|
| 200 | uložené, alebo tá istá správa už prišla v posledných 24 h (vráti sa pôvodné `id`) | hotovo |
| 400, 403, 413 | zlý tvar, cudzí pseudonym, priveľká správa | neopakovať tú istú správu |
| 404 | neplatný kľúč, vypnutá krabička alebo zlá téma – zámerne sa nerozlišuje | použiť záložnú cestu |
| 429 | denný limit; `Retry-After` hovorí, o koľko sekúnd skončí | počkať alebo použiť záložnú cestu |
| 503 | porucha alebo neúplné nastavenie relé | použiť záložnú cestu, skúsiť neskôr |

**Čítanie po stránkach:** keď príde presne 100 riadkov, môžu byť ďalšie. Stačí hneď zopakovať dotaz s posledným `id`; nič sa nestratí ani vtedy, keď sa zopakuje až o 15 minút.

### Kľúč krabičky a kontrolný výpočet

Krabička má tajomstvo K (32 bajtov) a z neho odvodí kľúč pre relé:

```text
K_rele = HKDF-SHA-256(IKM = K, soľ = "ORCHIDEA hlasenia v2", info = "rele", 32 bajtov)
Authorization: Bearer <base64url(K_rele) bez „=“>
odtlačok pre relé = SHA-256(K_rele) – zo surových 32 bajtov, nie z textu
```

Kontrolné hodnoty pre K = `00 01 02 … 1f`:

| Hodnota | Výsledok |
|---|---|
| `K_rele` (hex) | `fb7e33fd2308a933e057e9afc5ee642e0a802d799753af0cae9765d317e3c00a` |
| `Bearer` | `-34z_SMIqTPgV-mvxe5kLgqALXmXU68Mrpdl0xfjwAo` |
| odtlačok | `697a4e67ab616b800581c5a463b6e1d98042b63ccfcc74f2047f756fe68c0a54` |

Vypočítané cez `node:crypto` a stráži ich `test/kluce.test.ts`. Tento kľúč je verejný – nikdy ho nepouži naozaj.

## Nasadenie krok po kroku (pre vlastníka)

Tlačidlá v Cloudflare a GitHube sa občas premenujú. Keď niečo nenájdeš, hľadaj podľa významu. **Kľúče nikdy neposielaj do chatu, e-mailu ani do repozitára.**

### 1. Účet
1. Prihlás sa do Cloudflare s dvojfázovým overením.
2. Relé patrí do **druhého účtu Cloudflare** pod tým istým prihlásením, nie do účtu Prometea (rozhodnutie vlastníka 22. 12. 2026). Účet má všeobecný názov, bezplatný plán a žiadne platobné údaje. Bezplatné limity (100 000 požiadaviek denne) sú **spoločné pre celý účet**: keby niekto relé zahltil, zasiahne to aj ostatné Workery v ňom.

### 2. Databáza D1 v EÚ
1. V Cloudflare otvor **Storage & databases → D1 → Create database**.
2. Meno: `orchidea-kanal`.
3. V umiestnení údajov (Data location) zvoľ **jurisdikciu → European Union**. Nestačí „location hint“ – to je len želanie. **Jurisdikcia sa určuje pri vytvorení a neskôr sa nedá zmeniť.**
4. Skopíruj ID databázy (Database ID). Nie je tajné.
5. Vo `wrangler.jsonc` nahraď `DOPLNIT-ID-DATABAZY-D1` týmto ID (cez PR).

Kto má na počítači Wrangler, môže namiesto bodov 1 až 4 použiť `wrangler d1 create orchidea-kanal --jurisdiction=eu`. Nasadenie samo overí, že databáza je v EÚ, a ak nie je, zastaví sa.

### 3. Dva kľúče relé
Vo Windows PowerShelli vytvor čítací a registračný kľúč. Priečinok `KLUCE` musí byť mimo synchronizovaných priečinkov; cestu si uprav.

```powershell
foreach ($meno in 'rele-citaci', 'rele-registracny') {
  $b = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  $k = [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_')
  [IO.File]::WriteAllText("D:\KLUCE\$meno.txt", $k)
}
```

Zálohuj ich na USB. Čítací kľúč patrí aj na domáci server, registračný nikam inam.

### 4. Kľúč na nasadzovanie
V Cloudflare **My Profile → API Tokens → Create Token → Custom token**:
- práva: *Account → Workers Scripts → Edit* a *Account → D1 → Edit*, nič viac;
- účet: len ten jeden;
- platnosť: nastav koniec, napríklad o rok.

### 5. GitHub: prostredie s povinným schválením
1. Repozitár musí byť **verejný** – na bezplatnom účte povinné schválenie v súkromnom nefunguje.
2. **Settings → Environments → New environment**, meno presne `produkcia`.
3. Zapni **Required reviewers** a pridaj seba. Voľbu *Prevent self-review* nechaj vypnutú, inak si vlastné nasadenie neschváliš.
4. V **Deployment branches and tags** povoľ len vetvu `main`.
5. Do **Environment secrets** (nie do Repository secrets) pridaj `CLOUDFLARE_API_TOKEN` (krok 4) a `CLOUDFLARE_ACCOUNT_ID` (v Cloudflare na prehľade účtu).
6. **Settings → Branches / Rules:** vetvu `main` chráň – zmeny len cez PR s úspešnou kontrolou CI.

### 6. Prvé nasadenie
1. GitHub: **Actions → Nasadenie → Run workflow** (vetva `main`).
2. Keď prejdú kontroly, klikni **Review deployments → produkcia → Approve**.
3. Relé teraz beží, ale na všetko povolené odpovedá **503** – chýbajú mu kľúče. To je správne.

### 7. Tajomstvá relé
1. V Cloudflare otvor **Workers & Pages → orchidea-kanal → Settings → Variables and Secrets**.
2. Pridaj `CITACI_KLUC` a `REGISTRACNY_KLUC`, typ **Secret**, hodnoty zo súborov z kroku 3. Bez medzier a nového riadka.
3. Krátky, chýbajúci alebo v oboch rovnaký kľúč = stále 503.

### 8. Skúška
```powershell
[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
$rele = 'https://ADRESA-RELE'   # z Workers & Pages → orchidea-kanal
$c = @{ Authorization = 'Bearer ' + [IO.File]::ReadAllText('D:\KLUCE\rele-citaci.txt').Trim() }
Invoke-RestMethod "$rele/_stav" -Headers $c
```
Očakávaš prázdny zoznam `krabicky`. Bez hlavičky musí prísť chyba 404.

### 9. Vlastná doména (po skúške)
Vo `wrangler.jsonc` pridaj `routes` s vlastnou doménou a zmeň `workers_dev` na `false`. Na vlastnej doméne sa dá v Cloudflare zapnúť aj obmedzenie počtu požiadaviek (Rate limiting), ktoré zahltenie zastaví ešte pred relé.

## Prevádzka

### Zapísať krabičku
Potrebuješ pseudonym, tému a súbor s kľúčom krabičky pre relé (`K_rele`). Relé dostane len odtlačok:

```powershell
$k = [IO.File]::ReadAllText('D:\KLUCE\krabicka-rele.txt').Trim()
$b = [Convert]::FromBase64String($k.Replace('-', '+').Replace('_', '/') + '=')
$o = -join ([Security.Cryptography.SHA256]::Create().ComputeHash($b) | ForEach-Object { $_.ToString('x2') })
$r = @{ Authorization = 'Bearer ' + [IO.File]::ReadAllText('D:\KLUCE\rele-registracny.txt').Trim() }
$t = @{ pseudonym = 'PSEUDONYM'; odtlacok = $o; tema = 'TEMA' } | ConvertTo-Json -Compress
Invoke-RestMethod "$rele/_krabicky" -Method Post -Headers $r -ContentType 'application/json' -Body $t
```

### Vypnúť krabičku (stratená, predaná, ukradnutý kľúč)
```powershell
$t = @{ pseudonym = 'PSEUDONYM' } | ConvertTo-Json -Compress
Invoke-RestMethod "$rele/_krabicky/vypni" -Method Post -Headers $r -ContentType 'application/json' -Body $t
```
Platí okamžite. Staršie správy ostanú na čítanie. Späť ju zapne `/_krabicky/zapni`.

### Zmazať krabičku
Najprv ju vypni a počkaj, kým sa jej správy zmažú (30 dní po poslednej). Potom v tom istom príkaze použi `/_krabicky/zmaz`. Chyba 409 znamená, že je ešte zapnutá alebo má správy.

Ukradnutú krabičku nemaž, stačí vypnutá: zmazaná by sa pri zapnutej samoregistrácii mohla vrátiť aj so starým kľúčom.

### Zmeniť pseudonym
Pseudonym sa neprepisuje, zapíše sa nová krabička. **S novým kľúčom** je to jednoduché: zapíš novú a starú vypni. Keď má **kľúč ostať ten istý**, treba ho najprv starej krabičke odobrať, lebo jeden kľúč môže mať len jedna:

1. Vypni krabičku so starým pseudonymom.
2. Daj jej náhradný odtlačok, ku ktorému nikto nemá kľúč. Téma ostáva pôvodná:

   ```powershell
   $b = New-Object byte[] 32
   [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
   $n = -join ($b | ForEach-Object { $_.ToString('x2') })
   $t = @{ pseudonym = 'STARY-PSEUDONYM'; odtlacok = $n; tema = 'TEMA'; vymenit = $true } | ConvertTo-Json -Compress
   Invoke-RestMethod "$rele/_krabicky" -Method Post -Headers $r -ContentType 'application/json' -Body $t
   ```
3. Zapíš krabičku s novým pseudonymom a pôvodným odtlačkom (postup vyššie) a zmeň pseudonym aj v krabičke.
4. Staré správy ostanú na čítanie. Po 30 dňoch starú krabičku zmaž.

Kým nie je hotový krok 3, krabička dostáva 404 alebo 403.

### Vymeniť kľúče

| Čo uniklo alebo sa stratilo | Postup |
|---|---|
| kľúč krabičky | zapíš krabičku znova s novým odtlačkom a `vymenit = $true`; starý kľúč hneď prestane platiť |
| čítací kľúč | vytvor nový (krok 3), vymeň `CITACI_KLUC` (krok 7) a súbor na domácom serveri; správy medzitým čakajú v relé |
| registračný kľúč | vytvor nový a vymeň `REGISTRACNY_KLUC`; potom cez `/_stav` skontroluj, či nepribudla cudzia krabička |
| kľúč na nasadzovanie | v Cloudflare ho zruš (Roll/Delete), vytvor nový a vymeň `CLOUDFLARE_API_TOKEN` v prostredí `produkcia` |

### Samoregistrácia
Predvolene **vypnutá**. Pri `"SAMOREGISTRACIA": "ano"` sa neznáma krabička zapíše sama prvou platnou správou, najviac 3 nové za deň a len na tému, ktorú už používa zapnutá krabička zapísaná vlastníkom. Obsadený pseudonym sa prevziať nedá a čítacím ani registračným kľúčom sa krabička nezapíše. Kým je zapnutá, kto pozná tému, vie zapísať cudziu krabičku a z odpovede zistí, že téma existuje. Zapni ju len na chvíľu a potom pozri `/_stav` (`zapisala_sa_sama`).

### Keď niečo nejde

| Príznak | Čo urobiť |
|---|---|
| všetko je 503 | skontroluj obe tajomstvá (krok 7), `LIMIT_SPRAV_DEN` (1 až 999) a `SAMOREGISTRACIA` (`ano`/`nie`); potom stav Cloudflare na cloudflarestatus.com |
| server dostáva 404 | iný čítací kľúč než v Cloudflare, alebo zlá adresa |
| krabička dlho mlčí | `/_stav` → `posledna_sprava`; `null` znamená nič za 30 dní. Správy mohli ísť cez `ntfy.sh` |
| beh plánovača (Cron Triggers) je v Cloudflare označený ako neúspešný | mazanie zlyhalo alebo nestihlo zmazať všetko. Raz to nevadí, ďalší deň pokračuje. Keď sa to opakuje, zníž `LIMIT_SPRAV_DEN` alebo pozri stav D1 – staré správy inak ostávajú dlhšie než 30 dní |
| po nasadení je horšie | Cloudflare: **Workers & Pages → orchidea-kanal → Deployments → Rollback** na predošlú verziu |
| relé je úplne mimo | nič netreba robiť hneď: krabičky použijú `ntfy.sh` (drží správy asi 12 hodín) |

### Obnova po strate databázy
1. Skús **Time Travel** v D1 – vráti databázu do staršieho okamihu.
2. Inak vytvor novú databázu (krok 2), doplň jej ID, nasaď a znova zapíš krabičky podľa súborov v `KLUCE`.
3. Na domácom serveri netreba nič meniť: jeho staré `since` nové relé nepozná, preto vydá všetko od začiatku.

Relé nie je záloha. Hlásenia majú trvalé miesto na domácom serveri a na počítači vlastníka.

## Spotreba a limity

Bezplatný plán dovolí denne **100 000 zapísaných riadkov D1** a **100 000 požiadaviek** spolu za celý účet a 10 ms procesora na požiadavku. Uloženie jednej správy zapíše 3 riadky (správa a dva indexy – zmerané v lokálnom workerd). Zmazanie počítame opatrne tiež ako 3, spolu 6. Požiadavky sú správy + 96 čítaní servera + 1 upratovanie.

| Krabičiek | Správ na krabičku za deň | Požiadaviek za deň | Zápisov D1 za deň | Miesto po 30 dňoch (správy po 4 KiB) |
|---|---|---|---|---|
| 1 | 3 | 100 | 18 | 0,4 MB |
| 1 | 60 | 157 | 360 | 8 MB |
| 10 | 3 | 127 | 180 | 4 MB |
| 10 | 60 | 697 | 3 600 | 77 MB |
| 100 | 3 | 397 | 1 800 | 39 MB |
| 100 | 60 | 6 097 | 36 000 | 774 MB |

Tri správy denne sú bežný denný súhrn, 60 je predvolený strop (`LIMIT_SPRAV_DEN`). Posledný riadok sa zmestí do zápisov, ale nie do veľkosti bezplatnej databázy (500 MB, over v aktuálnom cenníku) – pri takom počte krabičiek strop zníž. Prečítané riadky limit neohrozujú: krabička na strope ich spôsobí asi 6 000 denne.

**`/_stav` nevolaj v slučke.** Počíta všetky uložené správy: jedno volanie prečíta približne toľko riadkov D1, koľko správ je uložených, a k tomu dnešné (zmerané v lokálnom workerd). Pri 100 krabičkách na strope je to asi 186 000 riadkov z bezplatných 5 miliónov denne; po ich vyčerpaní relé vracia všetkým 503. Stačí raz denne alebo keď niečo hľadáš.

| Limit | Hodnota |
|---|---|
| správa | 4 096 B, jeden riadok |
| nové správy krabičky | 60 za deň (UTC); opakované sa nepočítajú |
| jedna odpoveď pri čítaní | 100 správ, menej ako 0,5 MiB |
| zapísané krabičky | 500 |
| mazanie | raz denne, najviac 10 000 správ na beh; keď nestačí, beh skončí chybou a ďalší pokračuje |

**Známe obmedzenia:** kto pozná adresu relé, vie aj bez kľúča míňať denné požiadavky účtu – uložiť však nič nevie. Adresa sa objaví vo verejnom zázname nasadenia na GitHube; bezpečnosť na jej utajení nestojí. Relé počíta s jednou databázou D1 bez replikácie na čítanie; nezapínaj ju.

## Vývoj

Node.js 24+ a pnpm (verzia je v `package.json`). Za behu nie je žiadna závislosť.

```text
pnpm install --frozen-lockfile
pnpm run politika     # pravidlá repozitára, nepotrebujú inštaláciu
pnpm run typecheck
pnpm run test         # jednotkové testy nad node:sqlite a integračné v lokálnom workerd s D1
```

| Cesta | Účel |
|---|---|
| `src/tvar.ts` | tvar správ, témy a `id` – jediné miesto s formátom Orchidey |
| `src/obsluha.ts` | cesty, overenie a odpovede |
| `src/databaza.ts` | všetko SQL a limity |
| `src/kluce.ts`, `src/nastavenia.ts` | kľúče, odtlačky, kontrola nastavení |
| `migrations/` | schéma databázy; hotová migrácia sa už nemení |
| `scripts/over-databazu.ts` | poistka nasadenia: databáza musí byť v EÚ |
| `test/support/orchidea.ts` | prepis pravidiel, ktorými Orchidea odpovede číta |

Po zmene `wrangler.jsonc` vygeneruj typy: `rm worker-configuration.d.ts && pnpm exec wrangler types worker-configuration.d.ts`.

Bezpečnostnú chybu nahlás neverejne: GitHub → **Security → Report a vulnerability**.

## Licencia

[Apache License 2.0](LICENSE), rovnako ako Orchidea.
