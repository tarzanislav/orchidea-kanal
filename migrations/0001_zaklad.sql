-- Relé šifrovaných hlásení – základná schéma. Hotovú migráciu už nikdy nemeň, pridaj ďalšiu.
-- Neukladá sa kľúč krabičky (len jeho SHA-256), adresa IP ani nič z obsahu okrem samotnej šifry.

CREATE TABLE krabicky (
  pseudonym TEXT NOT NULL PRIMARY KEY CHECK (length(pseudonym) = 16),
  -- SHA-256 zo surových 32 bajtov kľúča krabičky, 64 malých šestnástkových číslic
  odtlacok TEXT NOT NULL UNIQUE CHECK (length(odtlacok) = 64),
  tema TEXT NOT NULL CHECK (length(tema) BETWEEN 24 AND 64),
  zapnuta INTEGER NOT NULL DEFAULT 1 CHECK (zapnuta IN (0, 1)),
  -- 1 = zapísala sa sama (prepínač SAMOREGISTRACIA)
  sama INTEGER NOT NULL DEFAULT 0 CHECK (sama IN (0, 1)),
  -- čas zápisu, milisekundy od 1970
  zapisana INTEGER NOT NULL
) STRICT;

CREATE TABLE spravy (
  -- poradie = čas prijatia v milisekundách; pri zhode alebo posune hodín o jedna viac než posledné, teda vždy rastie.
  -- Z neho vzniká id správy aj jej čas.
  poradie INTEGER NOT NULL PRIMARY KEY,
  tema TEXT NOT NULL,
  krabicka TEXT NOT NULL REFERENCES krabicky (pseudonym),
  -- SHA-256 celej správy – rozpoznanie opakovaného odoslania
  odtlacok TEXT NOT NULL CHECK (length(odtlacok) = 64),
  sprava TEXT NOT NULL CHECK (length(sprava) <= 4096)
) STRICT;

-- Index obsahuje aj poradie (rowid): čítanie témy od id a okno 24 h jednej krabičky.
CREATE INDEX spravy_tema ON spravy (tema);
CREATE INDEX spravy_krabicka ON spravy (krabicka);
