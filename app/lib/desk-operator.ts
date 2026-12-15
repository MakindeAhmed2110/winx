/** The only wallet that can open /ops. */
export const DESK_OPERATOR = "0x7224710300f8c18b2ed4928f43d6664ba613a812";

export function isDeskOperator(address: string | null | undefined) {
  return address?.toLowerCase() === DESK_OPERATOR;
}
