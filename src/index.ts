// Vstupný bod Workera: požiadavky a denný plánovač. Typ Env generuje `wrangler types` (worker-configuration.d.ts);
// tajomstvá v ňom zámerne nie sú – môžu chýbať a kód s tým počíta (503).
import { obsluz, upratuj } from './obsluha.ts';

interface Tajomstva {
  readonly CITACI_KLUC?: string;
  readonly REGISTRACNY_KLUC?: string;
}

export default {
  fetch: (ziadost, env) => obsluz(ziadost, { prostredie: env, db: env.DB, teraz: () => Date.now() }),
  scheduled: (udalost, env) => upratuj(env.DB, udalost.scheduledTime),
} satisfies ExportedHandler<Env & Tajomstva>;
