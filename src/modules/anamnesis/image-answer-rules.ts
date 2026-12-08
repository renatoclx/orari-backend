import { BadRequestException } from "@nestjs/common";
import { isPlainObject } from "./anamnesis-parse";

// Pergunta do tipo Imagem (ver docs/business-rules/anamnese.md): a resposta
// guarda só a referência de cada foto; os arquivos ficam cifrados à parte.
export const MAX_ANSWER_IMAGES = 20;
export const MAX_IMAGE_CAPTION = 200;
const IMAGE_KEYS = ["id", "caption", "date"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Foto na resposta: id, legenda opcional e a data da consulta em que entrou. */
export interface AnamnesisImageRef {
  id: string;
  caption?: string;
  date: string;
}

export interface ImageAnswer {
  images: AnamnesisImageRef[];
}

/** Como a resposta chega do cliente: a data é sempre definida pelo servidor. */
export interface ImageAnswerInput {
  images: { id: string; caption?: string }[];
}

/**
 * Formato da resposta: { images: [{ id, caption? }] }, de 1 a 20 fotos, sem
 * repetir. A legenda é aparada; vazia, some. Uma data enviada é ignorada.
 */
export function validateImageAnswer(
  value: unknown,
  fail: (reason: string) => never,
): ImageAnswerInput {
  if (
    !isPlainObject(value) ||
    !Array.isArray(value.images) ||
    Object.keys(value).some((key) => key !== "images")
  ) {
    return fail('informe { "images": [...] }');
  }
  if (value.images.length === 0) {
    return fail("informe ao menos uma foto");
  }
  if (value.images.length > MAX_ANSWER_IMAGES) {
    return fail(`informe até ${MAX_ANSWER_IMAGES} fotos`);
  }

  const images = value.images.map((raw: unknown, index) => {
    const imageFail = (reason: string): never =>
      fail(`foto ${index + 1}: ${reason}`);
    if (!isPlainObject(raw)) {
      return imageFail("foto inválida");
    }
    if (Object.keys(raw).some((key) => !IMAGE_KEYS.includes(key))) {
      return imageFail("campo não aceito");
    }
    if (typeof raw.id !== "string" || !UUID.test(raw.id)) {
      return imageFail("foto inválida");
    }
    if (raw.caption !== undefined && typeof raw.caption !== "string") {
      return imageFail("legenda inválida");
    }
    const caption = (raw.caption ?? "").trim();
    if (caption.length > MAX_IMAGE_CAPTION) {
      return imageFail(`a legenda aceita até ${MAX_IMAGE_CAPTION} caracteres`);
    }
    return { id: raw.id, ...(caption && { caption }) };
  });

  if (new Set(images.map((image) => image.id)).size !== images.length) {
    return fail("as fotos não podem se repetir");
  }
  return { images };
}

/**
 * Monta a resposta que será gravada. As fotos se acumulam: as do último
 * registro (sem as removidas pelo ADMIN) vêm primeiro, iguais e na mesma ordem,
 * com a data em que entraram; as novas vão para o fim, com a data da consulta.
 * Devolve também os ids novos, que o serviço liga ao registro.
 */
export function buildImageAnswer(
  label: string,
  next: ImageAnswerInput,
  consultationDate: string,
  previous: ImageAnswer | undefined,
  removedIds: ReadonlySet<string>,
): { value: ImageAnswer; newIds: string[] } {
  const fail = (reason: string): never => {
    throw new BadRequestException(`Resposta da pergunta "${label}": ${reason}`);
  };

  next.images.forEach((image, index) => {
    if (removedIds.has(image.id)) {
      fail(`foto ${index + 1}: esta foto foi removida da ficha`);
    }
  });

  const kept = (previous?.images ?? []).filter(
    (image) => !removedIds.has(image.id),
  );
  const unchanged = kept.every(
    (image, index) =>
      next.images[index]?.id === image.id &&
      next.images[index]?.caption === image.caption,
  );
  if (!unchanged) {
    fail(
      "as fotos de consultas anteriores não podem ser alteradas nem retiradas",
    );
  }

  const added = next.images
    .slice(kept.length)
    .map((image) => ({ ...image, date: consultationDate }));
  return {
    value: { images: [...kept, ...added] },
    newIds: added.map((image) => image.id),
  };
}
