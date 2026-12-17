export interface Upcaster {
  readonly type: string;
  readonly fromV: number;
  up(payload: unknown): unknown;
}

export function applyUpcasters(
  type: string,
  fromV: number,
  payload: unknown,
  upcasters: readonly Upcaster[],
): { readonly schemaV: number; readonly payload: unknown } {
  let v = fromV;
  let current = payload;
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const u of upcasters) {
      if (u.type === type && u.fromV === v) {
        current = u.up(current);
        v += 1;
        progressed = true;
        break;
      }
    }
  }
  return { schemaV: v, payload: current };
}
