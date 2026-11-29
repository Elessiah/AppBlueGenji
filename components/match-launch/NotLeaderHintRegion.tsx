import { showsNotLeaderHint, type MatchLaunchPhase, type MatchLaunchViewerRole } from "@/lib/shared/match-launch";
import styles from "./MatchLaunchCenter.module.css";

/**
 * Région d'état toujours présente de la modale de lancement, montée hors de
 * l'alternative confirmation / barre d'actions et remontée à chaque match
 * (`key`) : un lecteur d'écran annonce l'indice « le capitaine… déclare prête »
 * quand le droit de « Prêt » disparaît sur le match ouvert (rôle d'équipe retiré
 * en direct), pas quand on passe à un autre match. Vide, elle est masquée
 * (`.hintLive:empty`) : seul un `<div>` vide reste dans l'arbre.
 */
export function NotLeaderHintRegion({
  phase,
  viewer,
  text,
}: Readonly<{
  phase: MatchLaunchPhase;
  viewer: { role: MatchLaunchViewerRole; canDeclareReady: boolean };
  text: string;
}>) {
  return (
    <div /* NOSONAR S6819 — région live d'état, pas le résultat d'un formulaire */ role="status" className={styles.hintLive}>
      {showsNotLeaderHint(phase, viewer) && <p className={styles.hint}>{text}</p>}
    </div>
  );
}
