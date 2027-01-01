# Čo musí robiť Orchidea, aby relé fungovalo

Pre kód krabičky a domáceho servera. Podrobnosti sú v [README](../README.md). Tvar OH2 je dohodnutý 31. 12. 2026, záväzné sú spoločné vzory v `test/vzory/oh2.json`.

## Krabička

1. **Požiadavka:** `POST https://<relé>/<téma>`, telo je jeden riadok ASCII bez nového riadka na konci, najviac 4 096 B:

   ```text
   OH2 <pseudonym: 16 malých hex> <telo: base64url(S | šifra | značka) bez „=“>
   ```

   Krabička a počítač vlastníka majú spoločné tajomstvo K (32 bajtov). Pre každú správu:

   ```text
   S          = 16 náhodných bajtov, pre každú správu nové
   kľúč|nonce = HKDF-SHA-256(IKM = K, soľ = "ORCHIDEA hlasenia v2", info = "sprava" | S, 44 bajtov) → 32 | 12
   šifra      = AES-256-GCM, AAD = "OH2 <pseudonym>", obsah = počítadlo (8 B, big-endian) | text UTF-8
   ```
2. **Hlavička** `Authorization: Bearer <K_rele>` – 32 bajtov ako base64url bez `=`, 43 znakov. Posiela sa **len na naše relé**, nikdy na `ntfy.sh`. Odvodenie a kontrolné hodnoty sú v README.
3. **Tajomstvo K sa nikdy neposiela** – ani relé, ani na `ntfy.sh`, ani do denníka. `K_rele` relé pri každej správe vidí, K sa z neho odvodiť nedá; dokazuje len právo zapisovať, nie pravosť správy. Pravosť dokazuje značka AES-GCM.
4. **Iná téma pre relé než pre `ntfy.sh`.** Tému na `ntfy.sh` vidí cudzia služba a kto ju pozná, môže do nej písať. Server si navyše pamätá posledné `id` podľa témy; pri rovnakej téme by sa `id` oboch služieb prepisovali.
5. **Úspech je len stav 200.** Ostatné:

   | Stav | Čo urobiť |
   |---|---|
   | 400, 403, 413 | túto správu už na relé neposielať: vyradiť ju z radu, zapísať si chybu a **pokračovať ďalšou**. Nesmie zablokovať rad. |
   | 404, 429, 503, iný stav alebo bez spojenia | poslať záložnou cestou; relé skúsiť znova neskôr (pri 429 podľa `Retry-After`, ak príde) |
6. **Krabička s OH2 už OH1 neposiela**, ani záložnou cestou.
7. Pri opakovaní poslať **presne ten istý riadok**, nešifrovať znova. Len tak relé do 24 hodín spozná, že správu už má.

## Domáci server

1. **Čítanie:** `GET https://<relé>/<téma>/json?poll=1&since=<posledné id>` s čítacím kľúčom v `Authorization`; prvýkrát `since=all`. Každý riadok je JSON s poľami `id`, `time`, `event`, `topic`, `message`.
2. **Presne 100 riadkov = pýtať sa hneď znova** s posledným `id`, kým nepríde menej. Posledné `id` uložiť až po uložení správ.
3. **Prijímať OH2 skôr, než ho začne posielať prvá krabička.** Neznámy tvar by server zahodil a posunul by sa za neho.
4. **Tú istú správu možno dostať dvakrát**, aj s iným `id` – z relé aj z `ntfy.sh`, po obnove databázy alebo po neznámom `since`. Opakovanie preto rozpoznať podľa obsahu, nie podľa `id`.
5. **Neveriť relé.** Kto ho prevádzkuje alebo ovládne, vie správu zopakovať, zdržať aj zahodiť. Po dešifrovaní treba podľa počítadla **vnútri šifry** odmietnuť starú a prehratú správu a ohlásiť vynechanú. Čas `time` z relé na to nestačí. Kde sa dešifruje až na počítači vlastníka, patrí táto kontrola tam.
6. **Záložnú cestu čítať stále**, častejšie než raz za 12 hodín.
7. **Stav 429 pri čítaní ohlásiť vlastníkovi** – niekto minul denný limit účtu. Pri každej chybe nechať posledné `id` bez zmeny a skúsiť neskôr.

## Na spoločnú kontrolu

- Zápis krabičky na relé a čítanie s `Authorization` na strane Orchidey.
- Domáci server číta dnes v jednom kole len jednu stránku, pozná len OH1, neposiela `Authorization` a nad 200 správ denne ďalšie zahodí. Krabička pri každej chybe skúša stále tú istú správu na čele radu (stav kódu z 22. 12. 2026).
