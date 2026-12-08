import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { deleteStoredImage, processAndStoreImage } from "@/lib/server/image-upload";
import { updateUserAvatar } from "@/lib/server/users/avatar";
import { ACCOUNT_DELETED_ERROR } from "@/lib/shared/account-deletion";
import { isImageUploadError } from "@/lib/shared/image-upload-errors";
import { toDiskUploadPath, toServedUploadUrl } from "@/lib/shared/uploads";
import { IMAGE_CROP_FIELD, IMAGE_CROP_INVALID, parseImageCropField } from "@/lib/shared/image-crop";
import { readImageUploadForm } from "@/lib/server/request-body";
import { failureReason } from "@/lib/server/failure-reason";
import { ACCOUNT_WRITE_RULE, enforceRateLimit } from "@/lib/server/api-guard";

/**
 * Le ménage du fichier orphelin : un **résidu**, jamais un échec.
 *
 * `deleteStoredImage` relève toute erreur qui n'est pas `ENOENT`
 * (`lib/server/image-upload.ts`) — un disque en lecture seule, des droits qui
 * ont glissé après un déploiement. Or il est appelé **après** l'écriture qui
 * déréférence l'image : la base dit déjà la vérité, et laisser l'erreur
 * remonter rendrait un 500 sur une modification qui a bien eu lieu. L'écran ne
 * poserait alors pas son `setData` et continuerait d'afficher l'avatar retiré
 * jusqu'au prochain rechargement.
 *
 * Même arbitrage que le post-commit de `deleteOwnAccount`, pour la même raison.
 */
async function discardStoredImage(diskPath: string | null): Promise<void> {
  try {
    await deleteStoredImage(diskPath);
  } catch {
    // Fichier verrouillé ou disque en lecture seule : un résidu, pas un échec.
  }
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);

  const form = await readImageUploadForm(req, user.id);
  if (form instanceof Response) return form;

  const file = form.get("file");
  if (!(file instanceof File)) return fail("FILE_MISSING", 400);

  // La zone choisie dans la modale de recadrage ; absente, le gabarit seul.
  const crop = parseImageCropField(form.get(IMAGE_CROP_FIELD));
  if (!crop.ok) return fail(IMAGE_CROP_INVALID, 400);

  try {
    const diskPath = await processAndStoreImage(file, "avatar", user.id, crop.crop);
    const servedUrl = toServedUploadUrl(diskPath);
    // Un téléversement parti avant une suppression de compte reprend **après**
    // son commit, bloqué jusque-là sur le verrou de la ligne : l'écriture est
    // alors refusée, et c'est le fichier déjà posé sur le disque qu'il faut
    // reprendre — servi par `/api/uploads/avatars/…`, il survivrait seul à un
    // compte effacé dont on vient de promettre qu'il ne resterait rien.
    // L'adresse remplacée est rendue par l'écriture, relue sous le même verrou :
    // relue avant, elle pouvait avoir été renommée entre-temps (masquage).
    const replaced = await updateUserAvatar(user.id, servedUrl);
    if (!replaced) {
      // Le refus est le fait à rendre. Un `unlink` qui échoue ici ne doit pas le
      // masquer derrière un 400 : le compte est supprimé, c'est un 409 que
      // l'écran attend pour le dire en français.
      await discardStoredImage(diskPath);
      return fail(ACCOUNT_DELETED_ERROR, 409);
    }
    await discardStoredImage(toDiskUploadPath(replaced.previousUrl));
    return ok({ avatarUrl: servedUrl });
  } catch (error) {
    // Seuls les refus d'image sortent tels quels : ils disent au joueur quoi
    // changer à son fichier. Le reste (décodage, écriture sur disque) porte un
    // message interne, gardé au journal du serveur.
    const message = (error as Error).message;
    if (isImageUploadError(message)) return fail(message, 400);
    console.error("[profile] avatar upload failed:", failureReason(error));
    return fail("AVATAR_UPLOAD_FAILED", 400);
  }
}

export async function DELETE() {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;

  // **La base d'abord, le fichier ensuite.** L'ordre inverse effaçait l'image
  // avant l'écriture qui la déréférence : `updateUserAvatar` peut échouer (la
  // route n'a pas de `try/catch`, contrairement au POST) et `avatar_url`
  // pointait alors sur un fichier disparu — une image cassée, définitivement.
  //
  // Le refus est le même qu'au téléversement : une ligne supprimée n'accepte
  // plus rien, et annoncer « avatar supprimé » sur une écriture qui n'a rien
  // apparié serait faux. Ici, rien à reprendre — le fichier est encore là,
  // c'est le mode « anonymisation » qui l'emporte de son côté.
  const replaced = await updateUserAvatar(user.id, null);
  if (!replaced) return fail(ACCOUNT_DELETED_ERROR, 409);
  await discardStoredImage(toDiskUploadPath(replaced.previousUrl));
  return ok({ avatarUrl: null });
}
