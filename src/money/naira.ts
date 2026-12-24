/** The naira number the API returns, from a stored kobo column. */
export function nairaFromKobo(minor: bigint): number;
export function nairaFromKobo(minor: bigint | null): number | null;
export function nairaFromKobo(minor: bigint | null): number | null {
  return minor === null ? null : Number(minor) / 100;
}
