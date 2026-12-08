import crypto from "node:crypto";
import path from "node:path";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import sharp, { type ResizeOptions } from "sharp";
import { IMAGE_BLOCKED, isBlockedImage } from "@/lib/server/blocked-images";
import { cropRectToRegion, type CropRect, type ImageUploadKind } from "@/lib/shared/image-crop";
import { IMAGE_UPLOAD_MAX_BYTES, IMAGE_UPLOAD_MIME_TYPES, UPLOAD_NAME_RANDOM_BYTES } from "@/lib/shared/uploads";

/** Gabarits de sortie ; la liste vit dans le module pur, que lit aussi la modale de recadrage. */
export type UploadKind = ImageUploadKind;

const MAX_BYTES = IMAGE_UPLOAD_MAX_BYTES;
const MAX_DIMENSION = 8000;
const ALLOWED_MIME: ReadonlySet<string> = new Set(IMAGE_UPLOAD_MIME_TYPES);

const KIND_CONFIG: Record<
  UploadKind,
  { dir: string; relPrefix: string; width: number; height: number; fit: "cover" | "contain" | "inside"; quality: number }
> = {
  avatar: {
    dir: path.join(process.cwd(), "public", "uploads", "avatars"),
    relPrefix: "/uploads/avatars/",
    width: 256,
    height: 256,
    fit: "cover",
    quality: 80,
  },
  "team-logo": {
    dir: path.join(process.cwd(), "public", "uploads", "teams"),
    relPrefix: "/uploads/teams/",
    width: 512,
    height: 512,
    fit: "contain",
    quality: 82,
  },
  // Logo d'un partenaire : **ni recadré ni bordé**, seulement réduit au-delà de
  // 600 px. Il s'affiche entier (`contain`) dans une zone large quand la carte
  // n'a pas de bandeau, et en pastille carrée sur le bandeau sinon : un gabarit
  // 3:1 figé l'aurait entouré de marges transparentes, et un logo carré serait
  // devenu minuscule dans la pastille. Transparence gardée.
  "sponsor-logo": {
    dir: path.join(process.cwd(), "public", "uploads", "sponsors"),
    relPrefix: "/uploads/sponsors/",
    width: 600,
    height: 600,
    fit: "inside",
    quality: 82,
  },
  // Bandeau d'une carte partenaire : recadré au centre en 3:1, le format exact
  // de la zone d'image de la carte — l'aperçu de la modale montre donc ce que
  // la vitrine affichera.
  "sponsor-banner": {
    dir: path.join(process.cwd(), "public", "uploads", "sponsors"),
    relPrefix: "/uploads/sponsors/",
    width: 1200,
    height: 400,
    fit: "cover",
    quality: 82,
  },
  // Photo de bénévole : portrait carré recadré « cover », rendu en cercle côté UI.
  "benevole-photo": {
    dir: path.join(process.cwd(), "public", "uploads", "benevoles"),
    relPrefix: "/uploads/benevoles/",
    width: 256,
    height: 256,
    fit: "cover",
    quality: 80,
  },
  // Illustration ou logo d'un tournoi : **ni recadrée ni agrandie**, seulement
  // réduite si l'un de ses côtés dépasse 1600 px. Le cadrage se décide au rendu
  // (point focal, mode logo — `lib/shared/tournament-image.ts`) : c'est ce qui
  // laisse passer n'importe quel format, d'une bannière 21:9 à un logo en
  // portrait, là où un gabarit fixe aurait rogné l'un ou bordé l'autre. La
  // transparence d'un logo survit (WebP avec couche alpha).
  "tournament-image": {
    dir: path.join(process.cwd(), "public", "uploads", "tournaments"),
    relPrefix: "/uploads/tournaments/",
    width: 1600,
    height: 1600,
    fit: "inside",
    quality: 82,
  },
};

/** Format attendu d'après le type MIME déclaré (déjà filtré par `ALLOWED_MIME`). */
function formatFromMime(mime: string): "png" | "jpeg" | "webp" {
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg") return "jpeg";
  return "webp";
}

/** Options `sharp` du gabarit : recadré, réduit sans agrandir, ou contenu sur fond transparent. */
function resizeOptions(fit: (typeof KIND_CONFIG)[UploadKind]["fit"]): ResizeOptions {
  if (fit === "cover") return { fit: "cover", position: "centre" };
  if (fit === "inside") return { fit: "inside", withoutEnlargement: true };
  return { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } };
}

function detectFormat(buffer: Buffer): "png" | "jpeg" | "webp" | null {
  if (buffer.length < 12) return null;
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return "png";
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return "webp";
  }
  return null;
}

export async function processAndStoreImage(
  file: File,
  kind: UploadKind,
  ownerId: number,
  crop: CropRect | null = null,
): Promise<string> {
  if (!file || typeof file.size !== "number") {
    throw new Error("FILE_MISSING");
  }
  if (file.size > MAX_BYTES) {
    throw new Error("IMAGE_TOO_LARGE");
  }

  const arrayBuffer = await file.arrayBuffer();
  return storeImageBuffer(Buffer.from(arrayBuffer), file.type, kind, ownerId, crop);
}

/**
 * Le même traitement, à partir d'octets déjà en main.
 *
 * Tout ce qui suit la lecture du fichier vaut mot pour mot pour une image
 * **téléchargée** : la photo de profil d'un compte Google, copiée chez nous à
 * la connexion (`lib/server/user-avatar-import.ts`), doit subir les mêmes
 * contrôles de format et la même normalisation qu'un téléversement — c'est un
 * octet venu d'ailleurs dans les deux cas.
 *
 * Le corps a été extrait plutôt que recopié : une seconde implémentation aurait
 * fini par accepter ce que celle-ci refuse, et l'écart se serait creusé du côté
 * qui ne passe par aucun formulaire.
 *
 * @param buffer Octets de l'image.
 * @param declaredMime Type annoncé par la source ; confronté aux octets réels.
 * @param kind Gabarit de sortie (dimensions, cadrage, qualité).
 * @param ownerId Identifiant repris dans le nom du fichier.
 * @param crop Zone gardée, choisie dans la modale de recadrage — fractions de
 *   l'image **orientée** (`lib/shared/image-crop.ts`) ; `null` = le gabarit
 *   seul, comme avant l'outil.
 * @returns Le chemin disque relatif (`/uploads/...`) du fichier écrit.
 */
export async function storeImageBuffer(
  buffer: Buffer,
  declaredMime: string,
  kind: UploadKind,
  ownerId: number,
  crop: CropRect | null = null,
): Promise<string> {
  if (buffer.byteLength > MAX_BYTES) {
    throw new Error("IMAGE_TOO_LARGE");
  }
  if (!ALLOWED_MIME.has(declaredMime)) {
    throw new Error("IMAGE_FORMAT_INVALID");
  }

  const detected = detectFormat(buffer);
  if (!detected) {
    throw new Error("IMAGE_FORMAT_INVALID");
  }
  if (detected !== formatFromMime(declaredMime)) {
    throw new Error("IMAGE_FORMAT_INVALID");
  }

  // `autoOrient` : une photo de téléphone porte son sens dans l'EXIF, que la
  // sortie WebP ne garde pas — elle ressortait couchée. C'est aussi dans ce
  // repère redressé que le navigateur l'a montrée, donc que le rectangle de
  // recadrage a été choisi.
  const pipeline = sharp(buffer, { failOn: "error", autoOrient: true });
  const meta = await pipeline.metadata();

  if (!meta.width || !meta.height) {
    throw new Error("IMAGE_DIMENSIONS_INVALID");
  }
  if (meta.width > MAX_DIMENSION || meta.height > MAX_DIMENSION) {
    throw new Error("IMAGE_DIMENSIONS_INVALID");
  }
  if (meta.pages && meta.pages > 1) {
    throw new Error("IMAGE_ANIMATED_NOT_SUPPORTED");
  }

  const config = KIND_CONFIG[kind];

  // Le découpage passe **avant** le gabarit (`extract` puis `resize`) : le
  // gabarit s'applique alors à la zone choisie, et un cadre aux bonnes
  // proportions n'y est plus rogné.
  if (crop) {
    const oriented = meta.autoOrient ?? { width: meta.width, height: meta.height };
    pipeline.extract(cropRectToRegion(crop, oriented));
  }

  const resized = pipeline.resize(config.width, config.height, resizeOptions(config.fit));

  const output = await resized.webp({ quality: config.quality }).toBuffer();

  // Avatar ou logo d'équipe : une image bloquée (avatar supprimé par la
  // modération, décision D6, `blocked-images.ts`) n'est pas reposée.
  if ((kind === "avatar" || kind === "team-logo") && (await isBlockedImage(output, buffer))) {
    throw new Error(IMAGE_BLOCKED);
  }

  // 128 bits tirés du CSPRNG (audit PQ m12) : le nom est la seule clé d'une
  // image servie sans session — un avatar masqué par son titulaire reste lisible
  // à qui connaît l'URL. Les noms plus courts déjà sur disque restent servis.
  const hash = crypto.randomBytes(UPLOAD_NAME_RANDOM_BYTES).toString("hex");
  const filename = `${ownerId}-${hash}.webp`;
  const absPath = path.join(config.dir, filename);
  // Le dossier d'un gabarit ajouté après coup n'existe pas forcément sur un
  // serveur déjà déployé (seul son `.gitkeep` le crée) : l'écriture ne doit pas
  // en dépendre.
  await mkdir(config.dir, { recursive: true });
  await writeFile(absPath, output);

  return `${config.relPrefix}${filename}`;
}

export async function deleteStoredImage(relativePath: string | null | undefined): Promise<void> {
  if (!relativePath) return;
  const allowed =
    relativePath.startsWith("/uploads/avatars/") ||
    relativePath.startsWith("/uploads/teams/") ||
    relativePath.startsWith("/uploads/sponsors/") ||
    relativePath.startsWith("/uploads/benevoles/") ||
    relativePath.startsWith("/uploads/tournaments/");
  if (!allowed) return;

  const safeRelative = relativePath.replace(/^\/+/, "");
  if (safeRelative.includes("..")) return;

  const absPath = path.join(process.cwd(), "public", safeRelative);
  try {
    await unlink(absPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      throw err;
    }
  }
}
