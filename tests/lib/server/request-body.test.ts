import { beforeEach, describe, expect, it, jest } from "@jest/globals";

import {
  IMAGE_UPLOAD_BODY_MAX_BYTES,
  PAYLOAD_TOO_LARGE,
  isPayloadTooLarge,
  readBodyBytes,
  readFormDataBody,
  readImageUploadForm,
  readJsonBody,
  readJsonBodyOrFallback,
  readJsonObject,
  readOptionalJsonBody,
  readOptionalJsonObject,
} from "@/lib/server/request-body";
import { IMAGE_UPLOAD_RULE } from "@/lib/server/api-guard";
import { resetRateLimit } from "@/lib/server/rate-limit";
import { UNSUPPORTED_CONTENT_TYPE } from "@/lib/shared/request-origin";
import { IMAGE_UPLOAD_MAX_BYTES } from "@/lib/shared/uploads";

/**
 * `req.json()` et `req.formData()` lisaient tout le corps avant le moindre
 * contrôle — sur des routes anonymes, sur un Raspberry Pi. La lecture est
 * désormais bornée, par la taille annoncée **et** par la taille lue.
 */

/** Un corps fragmenté, sans `Content-Length` : n'annonce rien de sa taille. */
function chunkedRequest(chunks: Uint8Array[], onPull?: () => void): Request {
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      onPull?.();
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunks[index]);
      index += 1;
    },
  });
  return new Request("http://localhost/api/test", { method: "POST", body, duplex: "half" } as RequestInit);
}

describe("readBodyBytes", () => {
  it("rend le corps entier sous la borne", async () => {
    const req = new Request("http://localhost/api/test", { method: "POST", body: "bonjour" });
    await expect(readBodyBytes(req, 64)).resolves.toEqual(new TextEncoder().encode("bonjour"));
  });

  it("refuse sur la taille annoncée, sans lire le corps", async () => {
    const req = chunkedRequest([new Uint8Array(10)]);
    const announced = new Request(req, { headers: { "content-length": "1000000" } });
    await expect(readBodyBytes(announced, 64)).rejects.toThrow(PAYLOAD_TOO_LARGE);
    expect(announced.bodyUsed).toBe(false);
  });

  it("arrête la lecture d'un corps fragmenté dès qu'il dépasse la borne", async () => {
    let pulled = 0;
    const chunks = Array.from({ length: 100 }, () => new Uint8Array(16));
    const req = chunkedRequest(chunks, () => {
      pulled += 1;
    });
    await expect(readBodyBytes(req, 40)).rejects.toThrow(PAYLOAD_TOO_LARGE);
    // Trois morceaux de 16 octets suffisent à franchir 40 : le reste n'est jamais lu.
    expect(pulled).toBeLessThan(10);
  });

  it("rend un corps vide pour une requête sans corps", async () => {
    const req = new Request("http://localhost/api/test", { method: "POST" });
    await expect(readBodyBytes(req, 64)).resolves.toHaveLength(0);
  });

  it("ignore un Content-Length illisible, la lecture restant bornée", async () => {
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      body: "x".repeat(100),
      headers: { "content-length": "abc" },
    });
    await expect(readBodyBytes(req, 64)).rejects.toThrow(PAYLOAD_TOO_LARGE);
  });
});

/** Un envoi JSON, tel que le pose l'écran. */
function jsonRequest(body: string, contentType = "application/json"): Request {
  return new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": contentType },
    body,
  });
}

describe("readJsonBody", () => {
  it("analyse un corps JSON sous la borne", async () => {
    await expect(readJsonBody(jsonRequest(JSON.stringify({ a: 1 })))).resolves.toEqual({ a: 1 });
  });

  it("rejette un corps illisible, comme req.json()", async () => {
    await expect(readJsonBody(jsonRequest("{"))).rejects.toThrow(SyntaxError);
  });

  it("refuse au-delà de la borne donnée", async () => {
    const req = jsonRequest(JSON.stringify({ description: "x".repeat(200) }));
    const error = await readJsonBody(req, 100).catch((caught: unknown) => caught);
    expect(isPayloadTooLarge(error)).toBe(true);
  });

  /**
   * Le formulaire `enctype=text/plain` dont le nom de champ reconstitue un JSON
   * valide : `req.json()` le lisait comme un envoi de l'écran.
   */
  it.each([
    ["text/plain"],
    ["text/plain;charset=UTF-8"],
    ["application/x-www-form-urlencoded"],
    ["multipart/form-data; boundary=x"],
  ])("refuse un corps déclaré %s, qu'un formulaire HTML sait envoyer", async (contentType) => {
    const req = jsonRequest('{"a":"', contentType);
    await expect(readJsonBody(req)).rejects.toThrow(UNSUPPORTED_CONTENT_TYPE);
    // Refusé sans rien lire.
    expect(req.bodyUsed).toBe(false);
  });

  it("refuse un corps sans type déclaré", async () => {
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      body: new Uint8Array(new TextEncoder().encode("{}")),
    });
    expect(req.headers.get("content-type")).toBeNull();
    await expect(readJsonBody(req)).rejects.toThrow(UNSUPPORTED_CONTENT_TYPE);
  });

  it.each([
    ["application/json; charset=utf-8"],
    ["Application/JSON"],
    // Rapports CSP : API Reporting, puis ancienne directive `report-uri`.
    ["application/reports+json"],
    ["application/csp-report"],
  ])("accepte un corps déclaré %s", async (contentType) => {
    await expect(readJsonBody(jsonRequest("{}", contentType))).resolves.toEqual({});
  });
});


describe("readFormDataBody", () => {
  it("rend le formulaire, fichier compris", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" }));
    form.set("crop", "0,0,1,1");
    const req = new Request("http://localhost/api/test", { method: "POST", body: form });

    const read = await readFormDataBody(req);
    const file = read.get("file");
    expect(file).toBeInstanceOf(File);
    expect((file as File).size).toBe(3);
    expect(read.get("crop")).toBe("0,0,1,1");
  });

  it("laisse passer une image au plafond, enveloppe du multipart comprise", () => {
    expect(IMAGE_UPLOAD_BODY_MAX_BYTES).toBeGreaterThan(IMAGE_UPLOAD_MAX_BYTES);
  });
});

describe("readImageUploadForm", () => {
  beforeEach(() => resetRateLimit(IMAGE_UPLOAD_RULE.name));

  function upload(size: number): Request {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(size)], "a.png", { type: "image/png" }));
    return new Request("http://localhost/api/test", { method: "POST", body: form });
  }

  it("rend le formulaire d'un envoi ordinaire", async () => {
    const form = await readImageUploadForm(upload(10), 7);
    expect(form).toBeInstanceOf(FormData);
  });

  /**
   * Le même envoi, déjà sérialisé en octets : la lecture bornée annule alors un
   * simple flux d'octets, et non le générateur multipart d'undici, que certaines
   * versions de Node (24.14) refermaient deux fois (« ReadableStream is already
   * closed », ERREUR.txt EF-74) — ce cas ne dépend plus de la version locale.
   * Le flux multipart lui-même reste joué juste après : il passe sous la 24.22
   * de la production, et le code avale déjà l'échec de `reader.cancel()`.
   */
  async function serializedUpload(size: number): Promise<Request> {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(size)], "a.png", { type: "image/png" }));
    const encoded = new Response(form);
    return new Request("http://localhost/api/test", {
      method: "POST",
      body: await encoded.arrayBuffer(),
      headers: { "content-type": encoded.headers.get("content-type") ?? "" },
    });
  }

  it("dit IMAGE_TOO_LARGE d'un corps au-delà de la borne, sans le lire", async () => {
    const response = await readImageUploadForm(await serializedUpload(IMAGE_UPLOAD_BODY_MAX_BYTES + 1), 7);
    expect(response).toBeInstanceOf(Response);
    expect((response as Response).status).toBe(400);
    await expect((response as Response).json()).resolves.toEqual({ error: "IMAGE_TOO_LARGE" });
  });

  it("readImageUploadForm_streamedMultipartOverLimit_returnsImageTooLarge", async () => {
    const response = await readImageUploadForm(upload(IMAGE_UPLOAD_BODY_MAX_BYTES + 1), 7);

    expect((response as Response).status).toBe(400);
    await expect((response as Response).json()).resolves.toEqual({ error: "IMAGE_TOO_LARGE" });
  });

  it("readImageUploadForm_chunkedStreamOverLimit_cancelsWithoutReadingTheRest", async () => {
    const chunk = new Uint8Array(IMAGE_UPLOAD_BODY_MAX_BYTES);
    const pull = jest.fn((controller: ReadableStreamDefaultController<Uint8Array>) => controller.enqueue(chunk));
    const cancel = jest.fn<() => void>();
    const body = new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 });
    const init: RequestInit & { duplex: "half" } = {
      method: "POST",
      body,
      headers: { "content-type": "multipart/form-data; boundary=x" },
      duplex: "half",
    };

    const response = await readImageUploadForm(new Request("http://localhost/api/test", init), 7);

    expect((response as Response).status).toBe(400);
    await expect((response as Response).json()).resolves.toEqual({ error: "IMAGE_TOO_LARGE" });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(pull).toHaveBeenCalledTimes(2);
  });

  it("dit FILE_MISSING d'un corps illisible", async () => {
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      body: "pas un multipart",
      headers: { "content-type": "multipart/form-data; boundary=x" },
    });
    const response = await readImageUploadForm(req, 7);
    await expect((response as Response).json()).resolves.toEqual({ error: "FILE_MISSING" });
  });

  it("plafonne les envois d'un même compte", async () => {
    for (let i = 0; i < IMAGE_UPLOAD_RULE.limit; i += 1) {
      expect(await readImageUploadForm(upload(1), 7)).toBeInstanceOf(FormData);
    }
    const refused = await readImageUploadForm(upload(1), 7);
    expect((refused as Response).status).toBe(429);
    // Un autre compte n'en paie pas le prix.
    expect(await readImageUploadForm(upload(1), 8)).toBeInstanceOf(FormData);
  });
});

describe("readOptionalJsonBody — corps facultatif (ERREUR.txt EF-29 #528)", () => {
  const encode = (text: string) => new TextEncoder().encode(text);

  it("readOptionalJsonBody_emptyChunkedBodyWithoutType_returnsEmptyObject", async () => {
    // Envoi fragmenté sans `Content-Length` ni `Content-Type` : aucun octet lu vaut « pas de corps ».
    await expect(readOptionalJsonBody(chunkedRequest([]), "REFUS")).resolves.toEqual({ body: {} });
  });

  it("readOptionalJsonBody_noBody_returnsEmptyObject", async () => {
    const req = new Request("http://localhost/api/test", { method: "POST" });
    await expect(readOptionalJsonBody(req, "REFUS")).resolves.toEqual({ body: {} });
  });

  it("readOptionalJsonBody_validJson_returnsParsedBody", async () => {
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trigger: "AUTO" }),
    });
    await expect(readOptionalJsonBody(req, "REFUS")).resolves.toEqual({ body: { trigger: "AUTO" } });
  });

  it("readOptionalJsonBody_brokenJson_returnsRouteRefusal", async () => {
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{ pas du json",
    });
    await expect(readOptionalJsonBody(req, "REFUS")).resolves.toEqual({ refusal: "REFUS" });
  });

  it("readOptionalJsonBody_nonEmptyBodyWithoutJsonType_returnsUnsupportedContentType", async () => {
    await expect(readOptionalJsonBody(chunkedRequest([encode("{}")]), "REFUS")).resolves.toEqual({
      refusal: UNSUPPORTED_CONTENT_TYPE,
    });
  });

  it("readOptionalJsonBody_announcedNonJsonBody_refusedWithoutReading", async () => {
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "text/plain", "content-length": "2" },
      body: "{}",
    });
    await expect(readOptionalJsonBody(req, "REFUS")).resolves.toEqual({ refusal: UNSUPPORTED_CONTENT_TYPE });
    expect(req.bodyUsed).toBe(false);
  });

  it("readOptionalJsonBody_chunkedBodyWithForeignType_refusedWithoutReading", async () => {
    let pulls = 0;
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1;
          controller.enqueue(encode("{}"));
          controller.close();
        },
      }),
      duplex: "half",
    } as RequestInit);

    await expect(readOptionalJsonBody(req, "REFUS")).resolves.toEqual({ refusal: UNSUPPORTED_CONTENT_TYPE });
    expect(req.bodyUsed).toBe(false);
    expect(pulls).toBeLessThanOrEqual(1);
  });

  it("readOptionalJsonBody_foreignTypeWithZeroLength_returnsEmptyObject", async () => {
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "text/plain", "content-length": "0" },
    });

    await expect(readOptionalJsonBody(req, "REFUS")).resolves.toEqual({ body: {} });
  });

  it("readOptionalJsonBody_tooLarge_returnsPayloadTooLarge", async () => {
    const req = new Request("http://localhost/api/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "x".repeat(64) }),
    });
    await expect(readOptionalJsonBody(req, "REFUS", 16)).resolves.toEqual({ refusal: PAYLOAD_TOO_LARGE });
  });
});

describe("readOptionalJsonObject — corps facultatif en objet", () => {
  const json = (body: string) =>
    new Request("http://localhost/api/test", { method: "POST", headers: { "content-type": "application/json" }, body });

  it("readOptionalJsonObject_object_returnsBody", async () => {
    await expect(readOptionalJsonObject(json('{"a":1}'), "REFUS")).resolves.toEqual({ body: { a: 1 } });
  });

  it("readOptionalJsonObject_emptyBody_returnsEmptyObject", async () => {
    await expect(readOptionalJsonObject(chunkedRequest([]), "REFUS")).resolves.toEqual({ body: {} });
  });

  it.each<[string, string]>([
    ["null", "null"],
    ["tableau", "[1]"],
    ["nombre", "3"],
    ["chaîne", '"x"'],
  ])("readOptionalJsonObject_%s_returnsRefusal", async (_label, body) => {
    await expect(readOptionalJsonObject(json(body), "REFUS")).resolves.toEqual({ refusal: "REFUS" });
  });

  it("readOptionalJsonObject_brokenJson_returnsRefusal", async () => {
    await expect(readOptionalJsonObject(json("{pas"), "REFUS")).resolves.toEqual({ refusal: "REFUS" });
  });

  it("readOptionalJsonObject_tooLarge_returnsPayloadTooLarge", async () => {
    await expect(readOptionalJsonObject(json('"' + "x".repeat(64) + '"'), "REFUS", 16)).resolves.toEqual({
      refusal: PAYLOAD_TOO_LARGE,
    });
  });
});

describe("readJsonBodyOrFallback", () => {
  it("readJsonBodyOrFallback_validJson_returnsBody", async () => {
    await expect(readJsonBodyOrFallback(jsonRequest('{"a":1}'), {})).resolves.toEqual({ body: { a: 1 } });
  });

  it("readJsonBodyOrFallback_arrayBody_returnsFallback", async () => {
    await expect(readJsonBodyOrFallback(jsonRequest("[1,2]"), { a: 0 })).resolves.toEqual({ body: { a: 0 } });
  });

  it("readJsonBodyOrFallback_nullBody_returnsFallback", async () => {
    await expect(readJsonBodyOrFallback(jsonRequest("null"), { a: 0 })).resolves.toEqual({ body: { a: 0 } });
  });

  it("readJsonBodyOrFallback_invalidJson_returnsFallback", async () => {
    await expect(readJsonBodyOrFallback(jsonRequest("{nope"), null)).resolves.toEqual({ body: null });
  });

  it("readJsonBodyOrFallback_emptyBodyWithoutContentType_returnsFallback", async () => {
    const req = new Request("http://localhost/api/test", { method: "POST" });

    await expect(readJsonBodyOrFallback(req, {})).resolves.toEqual({ body: {} });
  });

  it("readJsonBodyOrFallback_foreignContentType_refuses415UnsupportedContentType", async () => {
    const read = await readJsonBodyOrFallback(jsonRequest("a=1", "application/x-www-form-urlencoded"), {});

    expect("refusal" in read).toBe(true);
    const refusal = (read as { refusal: Response }).refusal;
    expect(refusal.status).toBe(415);
    await expect(refusal.json()).resolves.toEqual({ error: UNSUPPORTED_CONTENT_TYPE });
  });

  it("readJsonBodyOrFallback_bodyOverLimit_refuses413PayloadTooLarge", async () => {
    const read = await readJsonBodyOrFallback(jsonRequest('"' + "x".repeat(64) + '"'), {}, 16);

    const refusal = (read as { refusal: Response }).refusal;
    expect(refusal.status).toBe(413);
    await expect(refusal.json()).resolves.toEqual({ error: PAYLOAD_TOO_LARGE });
  });
});

/** Revue de sécurité #598 : un JSON qui n'est pas un objet rendait `null.slot` (500 brut). */
describe("readJsonBodyOrFallback — JSON qui n'est pas un objet", () => {
  it("readJsonBodyOrFallback_jsonNull_returnsFallback", async () => {
    await expect(readJsonBodyOrFallback(jsonRequest("null"), { fallback: true })).resolves.toEqual({
      body: { fallback: true },
    });
  });

  it("readJsonBodyOrFallback_jsonNumber_returnsFallback", async () => {
    await expect(readJsonBodyOrFallback(jsonRequest("42"), {})).resolves.toEqual({ body: {} });
  });

  it("readJsonBodyOrFallback_jsonString_returnsFallback", async () => {
    await expect(readJsonBodyOrFallback(jsonRequest('"x"'), {})).resolves.toEqual({ body: {} });
  });

  it("readJsonBodyOrFallback_jsonArray_returnsFallback", async () => {
    await expect(readJsonBodyOrFallback(jsonRequest("[1]"), null)).resolves.toEqual({ body: null });
  });
});

describe("readJsonObject — corps requis en objet", () => {
  const json = (body: string, type = "application/json") =>
    new Request("http://localhost/api/test", { method: "POST", headers: { "content-type": type }, body });

  it("readJsonObject_object_returnsBody", async () => {
    await expect(readJsonObject(json('{"a":1}'), "REFUS")).resolves.toEqual({ body: { a: 1 } });
  });

  it.each<[string, string]>([
    ["null", "null"],
    ["tableau", "[1]"],
    ["nombre", "3"],
    ["chaîne", '"x"'],
  ])("readJsonObject_%s_returnsRefusal", async (_label, body) => {
    await expect(readJsonObject(json(body), "REFUS")).resolves.toEqual({ refusal: "REFUS" });
  });

  it("readJsonObject_brokenJson_returnsRefusal", async () => {
    await expect(readJsonObject(json("{pas"), "REFUS")).resolves.toEqual({ refusal: "REFUS" });
  });

  it("readJsonObject_tooLarge_returnsPayloadTooLarge", async () => {
    await expect(readJsonObject(json(`{"a":"${"x".repeat(64)}"}`), "REFUS", 16)).resolves.toEqual({
      refusal: PAYLOAD_TOO_LARGE,
    });
  });

  it("readJsonObject_notJsonContentType_returnsUnsupportedContentType", async () => {
    await expect(readJsonObject(json('{"a":1}', "text/plain"), "REFUS")).resolves.toEqual({
      refusal: UNSUPPORTED_CONTENT_TYPE,
    });
  });
});
