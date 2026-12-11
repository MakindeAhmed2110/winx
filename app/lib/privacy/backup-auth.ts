/** Signed to derive the AES key. This signature never leaves the browser. */
export const BACKUP_KEY_MESSAGE = "Winx testnet backup v1";

/** Separate key so a mainnet blob cannot be opened with the testnet signature. */
export const MAINNET_BACKUP_KEY_MESSAGE = "Winx mainnet backup v1";

/** Mainnet vault. Backups for this scope are stored apart from testnet rows. */
export const MAINNET_VAULT = "0xbb15002623e2986b4b8a3483e6c9ceb3f10680cf";

export function isMainnetScope(scope: string | undefined) {
  return (scope || "").toLowerCase() === MAINNET_VAULT;
}

export function backupKeyMessage(scope?: string) {
  return isMainnetScope(scope) ? MAINNET_BACKUP_KEY_MESSAGE : BACKUP_KEY_MESSAGE;
}

/** Signed over each upload. A different message, so it cannot decrypt the blob. */
export function backupAuthMessage(
  address: string,
  version: number,
  ciphertextSha256: string,
  scope?: string,
) {
  if (isMainnetScope(scope)) {
    return `Winx mainnet backup auth\n${address.toLowerCase()}\n${MAINNET_VAULT}\n${version}\n${ciphertextSha256}`;
  }
  return `Winx testnet backup auth\n${address.toLowerCase()}\n${version}\n${ciphertextSha256}`;
}
