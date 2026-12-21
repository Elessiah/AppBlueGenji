import type { DiscordCommunityStats } from "@/lib/shared/discord";
import type { MatchLiveState } from "@/lib/shared/live-streams";
import type { MatchFormat } from "@/lib/shared/match-format";
import type { MatchLaunchPhase } from "@/lib/shared/match-launch";
import { formatBoardStartAt } from "@/lib/shared/landing-board";
import type { Locale } from "@/lib/shared/locales";
import { MATCH_SECTION_LABELS } from "@/lib/shared/match-sections";
import type { TickerItem } from "@/lib/shared/ticker-items";
import type { TournamentBuckets, TournamentCard, TournamentGame } from "@/lib/shared/types";

export type LandingStats = {
  players: number;
  teams: number;
  tournaments: number;
  /**
   * Fréquentation du serveur Discord, à côté des chiffres du site.
   *
   * `null` quand Discord n'a pas répondu : le bloc de l'accueil garde alors son
   * bouton et se tait sur le nombre, plutôt que d'annoncer zéro membre.
   */
  discord: DiscordCommunityStats | null;
};

export type LandingLiveMatch = {
  id: number;
  team1Name: string | null;
  team2Name: string | null;
  /**
   * Fiche de l'engagé, résolue côté serveur par `entrantHref` : `/equipes/[id]`
   * pour une équipe, `/joueurs/[id]` pour l'entrée solo d'un tournoi
   * individuel. `null` quand la place est vide (bye, adversaire à désigner) —
   * il n'y a alors rien à ouvrir.
   */
  team1Href: string | null;
  team2Href: string | null;
  /**
   * Logo de l'engagé — celui de l'équipe, ou la copie d'avatar d'une entrée
   * solo (qui respecte déjà le réglage de visibilité de son joueur). Toujours
   * un fichier du site (`localUploadUrl`), `null` sinon : la carte retombe
   * alors sur l'initiale.
   */
  team1LogoUrl: string | null;
  team2LogoUrl: string | null;
  team1Score: number | null;
  team2Score: number | null;
  /**
   * Tête de série réelle de l'engagé, ou `null` quand elle n'existe pas (place
   * vide, rang introuvable). Colonne `seed` en ordre manuel ou d'inscription ;
   * rang figé au coup d'envoi quand le tournoi seede depuis le classement du
   * site (`loadFrozenRankingSeeds`) — la colonne n'y garde que l'ordre
   * d'arrivée. On ne dit rien quand on ne sait pas, plutôt qu'inventer.
   */
  team1Seed: number | null;
  team2Seed: number | null;
  bracket: string;
  /** Nom de la manche, en français (« Demi-finale »). */
  roundLabel: string;
  /** La même manche, en données : l'accueil anglais la nomme d'après elle. */
  round: LandingRound;
  /**
   * Format **de ce match**, et non du tournoi : « BlueGenji Survie » en joue
   * deux — sa qualification, qui tolère l'égalité, et son arbre final, qui
   * exige un vainqueur (`tournamentMatchFormat`, `lib/shared/bg-survie/rounds.ts`).
   * Lire `TournamentCard.matchFormat` étiquetait une demi-finale avec le
   * plafond de maps de la qualification.
   *
   * Résolu côté serveur, comme le reste de cette charge utile (`team1Href`,
   * `team1Seed`, `roundLabel`) : la carte n'a pas à connaître les phases.
   * `null` = tournoi en score libre.
   */
  matchFormat: MatchFormat | null;
  /** État de diffusion du match, dérivé (`lib/shared/live-streams.ts`). */
  liveState: MatchLiveState;
  /** Chaîne diffusant ce match ; `null` = casté sans lien, ou non casté. */
  liveUrl: string | null;
  /**
   * Phase de lancement du match (`matchLaunchPhase`) — jamais « À planifier » :
   * un tel match n'est pas mis en avant ({@link pickFeaturedMatchIndex}).
   * `SCHEDULED` = pas encore commencé ; la carte l'annonce avec son horaire.
   */
  launchPhase: FeaturedMatchPhase;
  /** Horaire annoncé (ISO) ; `null` = aucun. */
  startAt: string | null;
};

/** Phases qu'un match mis en avant peut porter. */
export type FeaturedMatchPhase = Extract<MatchLaunchPhase, "LAUNCHED" | "LOBBY" | "SCHEDULED">;

/** Ce que la sélection du match mis en avant lit d'un match du plateau. */
export type FeaturedMatchCandidate = {
  /** Match réellement à l'antenne (`isMatchLive`). */
  onAir: boolean;
  phase: MatchLaunchPhase;
  startAt: string | null;
};

const FEATURED_PHASE_RANK: Readonly<Partial<Record<MatchLaunchPhase, number>>> = {
  LAUNCHED: 1,
  LOBBY: 2,
  SCHEDULED: 3,
};

/** La phase peut-elle être celle du match mis en avant ? */
export function isFeaturedMatchPhase(phase: MatchLaunchPhase): phase is FeaturedMatchPhase {
  return FEATURED_PHASE_RANK[phase] !== undefined;
}

/** Teinte de la pastille d'état du match : le rouge est réservé à l'antenne. */
export type FeaturedMatchPillTone = "live" | "blue" | "waiting";

/**
 * Pastille d'état **du match** mis en avant — jamais celle du tournoi. `when` :
 * horaire d'un match en attente (« 5 oct. · 21:00 »), écrit à côté de la
 * pastille et non dedans, pour qu'elle tienne sur une ligne à 320 px.
 */
export type FeaturedMatchPill = {
  /** Clé de `landing.live.pill` : l'écran traduit, `label` reste le français. */
  kind: "live" | "playing" | "lobby" | "waiting";
  label: string;
  tone: FeaturedMatchPillTone;
  when: string | null;
};

/** État du tournoi sur la carte : une mention secondaire, jamais une pastille. */
export const FEATURED_TOURNAMENT_STATE_LABEL = "Tournoi en cours";

/**
 * Pastille d'un match daté à venir. Sa section de manche se dit « Planifié »
 * (`MATCH_SECTION_LABELS.WAITING`) ; la pastille de l'accueil garde ce libellé.
 */
export const FEATURED_PILL_WAITING_LABEL = "En attente de lancement";

/**
 * État du match mis en avant, dans les mots des sections de manche
 * (`MATCH_SECTION_LABELS`, `docs/features/ROUND_MATCH_SECTIONS.md`) pour
 * « En cours » et « Lancement » :
 *
 * - à l'antenne (`liveState === "LIVE"`) : « En direct », en rouge ;
 * - lancé : « En cours » ;
 * - heure venue : « Lancement » ;
 * - daté : « En attente de lancement », en violet qui respire (`waiting`),
 *   horaire dans `when` — aucune autre ligne ne le redit.
 *
 * La phase est figée au rendu serveur, et seule l'horloge fait passer un match
 * daté en lancement : sans relecture, la carte attendrait le sondage suivant.
 * `now = null` (rendu serveur, hydratation) : on s'en tient à la phase du
 * serveur, pour que les deux rendus coïncident.
 */
export function featuredMatchPill(
  match: Pick<LandingLiveMatch, "launchPhase" | "startAt" | "liveState">,
  now: number | null = Date.now(),
  locale: Locale = "fr",
): FeaturedMatchPill {
  if (match.liveState === "LIVE") return { kind: "live", label: "En direct", tone: "live", when: null };
  if (match.launchPhase === "LAUNCHED") {
    return { kind: "playing", label: MATCH_SECTION_LABELS.PLAYING, tone: "blue", when: null };
  }
  if (match.launchPhase === "LOBBY" || (now !== null && startTime(match.startAt) <= now)) {
    return { kind: "lobby", label: MATCH_SECTION_LABELS.LOBBY, tone: "blue", when: null };
  }
  const when = match.startAt === null ? "" : formatBoardStartAt(match.startAt, now ?? Date.now(), locale);
  return { kind: "waiting", label: FEATURED_PILL_WAITING_LABEL, tone: "waiting", when: when || null };
}

function startTime(iso: string | null): number {
  const parsed = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(parsed) ? Number.POSITIVE_INFINITY : parsed;
}

/**
 * Index du match que l'accueil met en avant, `-1` si aucun ne s'y prête.
 *
 * Ordre : le match à l'antenne, puis un match lancé (il se joue), puis un match
 * en lancement (son heure est venue), puis le **prochain** match daté. Un match
 * « À planifier » n'est jamais retenu : l'accueil le présentait comme le match
 * du moment d'un tournoi « En cours », alors que la fiche du tournoi le range
 * dans l'arbitrage, en attente d'une date. À rang égal, l'ordre du plateau
 * départage — l'horaire le plus proche d'abord pour les matchs datés.
 */
export function pickFeaturedMatchIndex(candidates: readonly FeaturedMatchCandidate[]): number {
  const onAir = candidates.findIndex((candidate) => candidate.onAir);
  if (onAir !== -1) return onAir;
  let best = -1;
  let bestRank = Number.POSITIVE_INFINITY;
  let bestStart = Number.POSITIVE_INFINITY;
  candidates.forEach((candidate, index) => {
    const rank = FEATURED_PHASE_RANK[candidate.phase];
    if (rank === undefined) return;
    const start = startTime(candidate.startAt);
    const earlierSameRank = rank === bestRank && candidate.phase === "SCHEDULED" && start < bestStart;
    if (rank < bestRank || earlierSameRank) {
      best = index;
      bestRank = rank;
      bestStart = start;
    }
  });
  return best;
}

/** Plafond du carrousel de la carte « en cours » : au-delà, un tour complet dépasserait la minute. */
export const LANDING_CAROUSEL_MAX_MATCHES = 12;

/**
 * Matchs que fait défiler le carrousel de la carte « en cours », en index du
 * plateau, dans l'**ordre chronologique**.
 *
 * Mêmes candidats que la mise en avant ({@link pickFeaturedMatchIndex}) : un
 * match à l'antenne, lancé, en lancement ou daté — jamais « À planifier »,
 * terminé ou sans adversaire. Un match qui se joue sans horaire passe devant
 * (il a commencé) ; à horaire égal, l'ordre du plateau départage.
 *
 * Au-delà de {@link LANDING_CAROUSEL_MAX_MATCHES}, on garde les premiers — en
 * décalant la fenêtre s'il le faut pour que le match mis en avant
 * (`featuredIndex`) en fasse toujours partie : c'est sur lui que s'ouvre la carte.
 */
export function carouselMatchOrder(
  candidates: readonly FeaturedMatchCandidate[],
  featuredIndex: number,
  max: number = LANDING_CAROUSEL_MAX_MATCHES,
): number[] {
  const eligible = candidates
    .map((candidate, index) => ({ candidate, index }))
    .filter(({ candidate }) => candidate.onAir || isFeaturedMatchPhase(candidate.phase));
  const sortKey = ({ candidate }: (typeof eligible)[number]): number => {
    const start = startTime(candidate.startAt);
    if (start !== Number.POSITIVE_INFINITY) return start;
    return candidate.onAir || candidate.phase !== "SCHEDULED" ? Number.NEGATIVE_INFINITY : start;
  };
  // `sort` est stable : à clé égale, l'ordre du plateau est conservé.
  const ordered = [...eligible]
    .sort((left, right) => {
      const a = sortKey(left);
      const b = sortKey(right);
      if (a === b) return 0;
      return a < b ? -1 : 1;
    })
    .map(({ index }) => index);
  if (ordered.length <= max) return ordered;
  const featuredPosition = ordered.indexOf(featuredIndex);
  const start = featuredPosition < max ? 0 : featuredPosition - max + 1;
  return ordered.slice(start, start + max);
}

/**
 * Cible du bouton « Regarder le live » de l'accueil.
 *
 * Résolue côté serveur et volontairement absente tant qu'aucun match n'est
 * réellement à l'antenne : un bouton qui mène vers une chaîne hors ligne est
 * pire que pas de bouton du tout.
 */
export type LandingLiveStream = {
  tournamentId: number;
  tournamentName: string;
  /** Chaîne officielle du tournoi, déjà normalisée. */
  url: string;
};

export type LandingLive = {
  tournament: TournamentCard;
  currentMatch: LandingLiveMatch | null;
  /**
   * Matchs du carrousel de la carte, dans l'ordre chronologique
   * ({@link carouselMatchOrder}) ; `currentMatch` en fait partie. Absent : la
   * carte ne montre que `currentMatch`.
   */
  matches?: LandingLiveMatch[];
  viewers: number;
  game: string;
  phase: string;
  /**
   * Cible du bouton « Regarder le live ». `null` tant qu'aucun match n'est à
   * l'antenne — le bouton disparaît alors plutôt que de mener nulle part.
   */
  stream: LandingLiveStream | null;
};

export type LandingLeaderboardRow = {
  rank: number;
  teamId: number;
  /**
   * Forme affichable du nom, `null` quand il ne garde rien de visible : la
   * ligne est commune aux deux langues, le repli traduit (« Équipe #id » /
   * « Team #id ») est donc posé par la vue.
   */
  teamName: string | null;
  logoUrl: string | null;
  wins: number;
  losses: number;
  /** Matchs clos sans vainqueur — affichés seulement s'il y en a. */
  draws: number;
  points: number;
  /**
   * Évolution sur 7 jours. `new` : l'équipe n'était pas au classement il y a
   * une semaine (premier match compté depuis) — ni montée ni stable.
   */
  trend: "up" | "down" | "flat" | "new";
  trendValue: number;
};

export type LandingCalendarEvent = {
  tournamentId: number;
  name: string;
  /** Jeu du tournoi, lu sur la donnée — jamais déduit du nom. */
  game: TournamentGame;
  startAt: string;
  registrationOpenAt: string;
  registrationCloseAt: string;
  state: "UPCOMING" | "REGISTRATION" | "RUNNING" | "FINISHED";
  maxTeams: number;
  registeredTeams: number;
};

export type LandingTickerPayload = {
  /** Phrases, résultats et champions, rédigés dans la langue de la page (`TICKER_RESULTS.md`). */
  items: TickerItem[];
};

/*
 * Ce que l'accueil a le droit de présenter sous « Tournois en cours et à venir ».
 *
 * La section concaténait les **quatre** paniers, panier `finished` compris, si
 * bien qu'un tournoi terminé figurait dans la grille — et, la carte mise en
 * avant tombant sur le même repli, pouvait devenir le « PROCHAIN TOURNOI » du
 * compte à rebours du hero, dont la cible est alors une date passée. Un
 * tournoi clos n'est ni en cours ni à venir : il n'appartient à aucune des
 * deux vues, et son écran est le palmarès.
 *
 * La règle est écrite ici, une fois, plutôt qu'à chacun des deux endroits qui
 * lisent les paniers : une exclusion recopiée est une exclusion qu'on oublie
 * au troisième appelant. `getLandingCalendar` exclut `finished` de même, mais
 * pas `activeTournamentCards` tel quel : « Prochains événements » ne montre
 * rien de déjà lancé (voir sa propre règle, dans `landing-service.ts`).
 */

/**
 * Ordre du calendrier : ce qui commence le plus tôt d'abord.
 *
 * `listTournamentBuckets` trie `start_at` **décroissant**, et c'est le bon
 * ordre pour ce qu'il sert d'abord — la liste des tournois terminés de
 * `/tournois`, où la dernière édition se lit en haut. L'accueil, lui, parle de
 * ce qui **arrive** : il lisait donc systématiquement le tournoi le plus
 * lointain, et le hero décomptait jusqu'à lui. On retrie ici plutôt que de
 * toucher à l'`ORDER BY`, qui est partagé.
 *
 * Une date illisible est renvoyée en fin de liste au lieu de rendre `NaN` : un
 * comparateur qui rend `NaN` ne trie plus rien du tout, silencieusement, et ce
 * serait toute la section qui reviendrait à l'ordre d'origine.
 */
export function compareByStartAt(left: TournamentCard, right: TournamentCard): number {
  const leftAt = new Date(left.startAt).getTime();
  const rightAt = new Date(right.startAt).getTime();
  if (Number.isNaN(leftAt)) return Number.isNaN(rightAt) ? 0 : 1;
  if (Number.isNaN(rightAt)) return -1;
  return leftAt - rightAt;
}

/**
 * Tournois affichables par la grille de l'accueil, dans l'ordre où elle les
 * range : en cours d'abord (ce qui se joue maintenant), puis à venir, puis
 * ouverts aux inscriptions. Jamais un tournoi terminé.
 *
 * Les paniers gardent cet ordre-là — il dit un état, pas une date — mais
 * **à l'intérieur** de chacun, le plus proche passe devant : la grille montrait
 * les trois tournois qui démarrent le plus tard.
 */
export function activeTournamentCards(buckets: TournamentBuckets): TournamentCard[] {
  return [
    ...[...buckets.running].sort(compareByStartAt),
    ...[...buckets.upcoming].sort(compareByStartAt),
    ...[...buckets.registration].sort(compareByStartAt),
  ];
}

/**
 * Tournoi mis en avant sur l'accueil : la grande carte de la section, et la
 * cible du compte à rebours « PROCHAIN TOURNOI » du hero.
 *
 * L'ordre de préférence n'est pas celui de la grille : le hero décompte
 * jusqu'à `startAt`, donc un tournoi **à venir** passe avant un tournoi déjà
 * lancé, dont le coup d'envoi est derrière nous. `null` quand rien n'est
 * visible — la carte affiche alors son état vide, plutôt que de repêcher une
 * archive.
 *
 * À l'intérieur d'un panier, c'est le tournoi **le plus proche** qui est pris
 * (`compareByStartAt`) et non le premier venu : les paniers arrivent triés
 * `start_at` décroissant, si bien que le hero annonçait « PROCHAIN TOURNOI »
 * en décomptant jusqu'au plus lointain — celui qu'on verrait en dernier.
 */
export function chooseFeaturedTournament(buckets: TournamentBuckets): TournamentCard | null {
  const soonest = (cards: TournamentCard[]): TournamentCard | undefined =>
    cards.length === 0 ? undefined : [...cards].sort(compareByStartAt)[0];

  return soonest(buckets.upcoming) ?? soonest(buckets.registration) ?? soonest(buckets.running) ?? null;
}

/*
 * Pas de `inferGameLabel` ici : le jeu est une donnée du tournoi
 * (`TournamentCard.game`). Les fonctions qui vivaient à cet endroit le
 * devinaient d'après le nom, repli sur « Overwatch » — un tournoi Marvel
 * Rivals dont le nom ne contenait ni « marvel » ni « rivals » s'affichait donc
 * Overwatch sur toute la vitrine. Libellés : `lib/shared/tournament-labels.ts`.
 */

/**
 * Sous ce nombre de spectateurs, l'audience de la carte du direct n'est
 * jamais montrée : un visiteur qui tombe sur un tournoi tout juste lancé
 * lirait « 0 » ou « 1 » — le staff qui vérifie la page — ce qui décourage
 * plutôt que ça n'informe.
 */
const MIN_DISPLAYED_LIVE_VIEWERS = 2;

/** Audience à afficher sur la carte du direct, ou `null` sous le seuil. */
export function visibleLiveViewerCount(viewers: number): number | null {
  return viewers >= MIN_DISPLAYED_LIVE_VIEWERS ? viewers : null;
}

/** Manche du match mis en avant : sa nature, et son numéro. */
export type LandingRound = { kind: "final" | "semi" | "quarter" | "round" | "groupTiebreak"; number: number };

/**
 * Nature d'une manche d'après son tableau et le nombre de ses matchs : un seul
 * match du tableau principal (ou de la grande finale) est la finale, deux une
 * demi-finale, quatre des quarts ; sinon une manche numérotée. En **poules**
 * (`groupPhase`), le nombre de matchs ne dit rien du stade : toujours numérotée.
 */
export function landingRound(
  bracket: string,
  roundNumber: number,
  matchCount: number,
  groupPhase = false,
): LandingRound {
  if (bracket === "GROUP_TIEBREAK") return { kind: "groupTiebreak", number: roundNumber };
  if (groupPhase) return { kind: "round", number: roundNumber };
  if ((bracket === "UPPER" || bracket === "GRAND") && matchCount === 1) return { kind: "final", number: roundNumber };
  if (matchCount === 2) return { kind: "semi", number: roundNumber };
  if (matchCount === 4) return { kind: "quarter", number: roundNumber };
  return { kind: "round", number: roundNumber };
}

/** Nom français d'une manche (`roundLabel`). */
export function frenchRoundLabel(round: LandingRound): string {
  switch (round.kind) {
    case "final":
      return "Finale";
    case "semi":
      return "Demi-finale";
    case "quarter":
      return "Quarts de finale";
    case "groupTiebreak":
      return "Barrage de poule";
    default:
      return `Manche ${round.number}`;
  }
}

export function inferPhaseLabel(match: LandingLiveMatch | null): string {
  if (!match) {
    return "EN ATTENTE";
  }

  const label = match.roundLabel.toUpperCase();
  if (label.includes("FINALE")) {
    return "PHASE FINALE";
  }
  if (label.includes("DEMI")) {
    return "PHASE FINALE";
  }
  if (label.includes("QUART")) {
    return "PHASE ÉLIMINATOIRE";
  }
  return label;
}

/*
 * Pas de `toBestOfLabel` ici : le format de match est une donnée du tournoi
 * (`TournamentCard.matchFormat`), pas une déduction du nom de la manche. La
 * fonction qui vivait à cet endroit devinait « BO5 » en finale et « BO3 »
 * partout ailleurs, si bien qu'un tournoi réglé en FT3 s'annonçait « BO3 » sur
 * l'accueil — et un tournoi en score libre, « BO3 » aussi. La notation ne
 * s'écrit plus qu'à un seul endroit, `matchFormatLabel`
 * (`lib/shared/match-format.ts`), qui lit le réglage au lieu de l'inventer.
 */

