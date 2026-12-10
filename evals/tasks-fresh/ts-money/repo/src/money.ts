/** An amount written as text, e.g. "19.99" or "-5". */
export function parseAmount(text: string): number {
  return parseFloat(text);
}
