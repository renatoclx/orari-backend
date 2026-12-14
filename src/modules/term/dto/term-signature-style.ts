// Formas da assinatura aceitas nas entradas; espelham o enum TermSignatureStyle.
export const TERM_SIGNATURE_STYLES = ["DRAWN", "TYPED"] as const;
export type TermSignatureStyleValue = (typeof TERM_SIGNATURE_STYLES)[number];
