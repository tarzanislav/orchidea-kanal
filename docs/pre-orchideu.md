# Čo musí robiť Orchidea, aby relé fungovalo

Pre kód krabičky a domáceho servera. Podrobnosti sú v [README](../README.md). OH2 je návrh, záväzný po spoločnej kontrole.

## Krabička

1. **Požiadavka:** `POST https://<relé>/<téma>`, telo je jeden riadok ASCII bez nového riadka na konci, najviac 4 096 B:

   ```text
   OH2 <pseudonym: 16 malých hex> <telo: base64url bez „=“>
   ```
2. **Hlavička** `Authorization: Bearer <K_rele>` – 32 bajtov ako base64url bez `=`, 43 znakov. Posiela sa **len na naše relé**, nikdy na `ntfy.sh`. Odvodenie a kontrolné hodnoty sú v README.
3. **Kľúč pečate sa nikdy neposiela** – ani relé, ani na `ntfy.sh`, ani do denníka. Odvodí sa s iným `info` než `rele`. `K_rele` relé pri každej správe vidí; dokazuje len právo zapisovať, nie pravosť správy.
4. **Iná téma pre relé než pre `ntfy.sh`.** Tému na `ntfy.sh` vidí cudzia služba a kto ju pozná, môže do nej písať. Server si navyše pamätá posledné `id` podľa témy; pri rovnakej téme by sa `id` oboch služieb prepisovali.
5. **Úspech je len stav 200.** Ostatné:

   | Stav | Čo urobiť |
   |---|---|
   | 400, 403, 413 | túto správu už na relé neposielať: vyradiť ju z radu, zapísať si chybu a **pokračovať ďalšou**. Nesmie zablokovať rad. |
   | 404, 429, 503, iný stav alebo bez spojenia | poslať záložnou cestou; relé skúsiť znova neskôr (pri 429 podľa `Retry-After`, ak príde) |
6. Pri opakovaní poslať **presne ten istý riadok**, nešifrovať znova. Len tak relé do 24 hodín spozná, že správu už má.

## Domáci server

1. **Čítanie:** `GET https://<relé>/<téma>/json?poll=1&since=<posledné id>` s čítacím kľúčom v `Authorization`; prvýkrát `since=all`. Každý riadok je JSON s poľami `id`, `time`, `event`, `topic`, `message`.
2. **Presne 100 riadkov = pýtať sa hneď znova** s posledným `id`, kým nepríde menej. Posledné `id` uložiť až po uložení správ.
3. **Prijímať OH2 skôr, než ho začne posielať prvá krabička.** Neznámy tvar by server zahodil a posunul by sa za neho.
4. **Tú istú správu možno dostať dvakrát**, aj s iným `id` – z relé aj z `ntfy.sh`, po obnove databázy alebo po neznámom `since`. Opakovanie preto rozpoznať podľa obsahu, nie podľa `id`.
5. **Neveriť relé.** Kto ho prevádzkuje alebo ovládne, vie správu zopakovať, zdržať aj zahodiť. Po dešifrovaní treba podľa počítadla alebo času **pod pečaťou** odmietnuť starú a prehratú správu a ohlásiť vynechanú. Čas `time` z relé na to nestačí. Kde sa dešifruje až na počítači vlastníka, patrí táto kontrola tam.
6. **Záložnú cestu čítať stále**, častejšie než raz za 12 hodín.
7. **Stav 429 pri čítaní ohlásiť vlastníkovi** – niekto minul denný limit účtu. Pri každej chybe nechať posledné `id` bez zmeny a skúsiť neskôr.

## Na spoločnú kontrolu

- Presný tvar OH2, `info` kľúča pečate a pole s počítadlom.
- Domáci server číta dnes v jednom kole len jednu stránku, pozná len OH1, neposiela `Authorization` a nad 200 správ denne ďalšie zahodí. Krabička pri každej chybe skúša stále tú istú správu na čele radu (stav kódu z 22. 12. 2026).
