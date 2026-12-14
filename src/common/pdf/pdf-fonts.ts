import { dirname, join, resolve } from "node:path";
// O pdfmake exporta uma instância (module.exports); só o `import =` a mantém inteira.
// eslint-disable-next-line @typescript-eslint/no-require-imports
import pdfmake = require("pdfmake");

// Fonte que acompanha o pdfmake (Roboto, com acentos do português).
const FONTS_DIR = join(
  dirname(require.resolve("pdfmake/package.json")),
  "fonts",
  "Roboto",
);

// Fonte dos títulos, a mesma do sistema (Plus Jakarta Sans, licença OFL, em
// assets/fonts). A pasta parte da raiz do projeto, onde a API roda (local e na
// imagem, WORKDIR /app): o caminho relativo ao arquivo mudaria entre src e dist.
const TITLE_FONTS_DIR = resolve(
  process.cwd(),
  "assets",
  "fonts",
  "plus-jakarta-sans",
);

// Únicas pastas que o pdfmake pode ler (política de acesso local).
export const PDF_FONT_DIRS = [FONTS_DIR, TITLE_FONTS_DIR];

/**
 * Registra as fontes e fecha o acesso do pdfmake a recursos externos. Pode ser
 * chamada por mais de um serviço de PDF: a configuração é a mesma e é feita uma
 * única vez.
 */
let configured = false;
export function configurePdfFonts(): void {
  if (configured) return;
  configured = true;

  pdfmake.setFonts({
    Roboto: {
      normal: join(FONTS_DIR, "Roboto-Regular.ttf"),
      bold: join(FONTS_DIR, "Roboto-Medium.ttf"),
      italics: join(FONTS_DIR, "Roboto-Italic.ttf"),
      bolditalics: join(FONTS_DIR, "Roboto-MediumItalic.ttf"),
    },
    // Títulos: o peso normal é o semi-negrito; `bold` é o negrito.
    Jakarta: {
      normal: join(TITLE_FONTS_DIR, "PlusJakartaSans-SemiBold.woff"),
      bold: join(TITLE_FONTS_DIR, "PlusJakartaSans-Bold.woff"),
      italics: join(TITLE_FONTS_DIR, "PlusJakartaSans-SemiBold.woff"),
      bolditalics: join(TITLE_FONTS_DIR, "PlusJakartaSans-Bold.woff"),
    },
  });
  // O documento só tem texto: nada de baixar recursos nem ler arquivos além das fontes.
  pdfmake.setUrlAccessPolicy(() => false);
  pdfmake.setLocalAccessPolicy((path) =>
    PDF_FONT_DIRS.some((dir) => path.startsWith(dir)),
  );
}
