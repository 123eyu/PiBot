/** Trust verifier fields only. Native error messages can contain local paths and certificate data. */
export function updateSignatureFailure(platform: NodeJS.Platform, error: unknown) {
  if (!(error instanceof Error) || !("code" in error)) return;
  if (
    platform === "darwin" &&
    error.code === -1 &&
    "domain" in error &&
    error.domain === "SQRLCodeSignatureErrorDomain"
  ) {
    // Squirrel verifies the downloaded bundle against the running app's designated requirement.
    return "macos_code_signature_rejected";
  }
  if (platform !== "win32" || error.code !== "ERR_UPDATER_INVALID_SIGNATURE") return;
  // In electron-updater 6.8.9 the NSIS rejection also covers invalid, unsigned and untrusted
  // files. Only a Valid Authenticode result that its publisher comparison rejected is a mismatch.
  const marker = ", raw info: ";
  const message = error.message;
  if (
    message.length > 256 * 1024 ||
    !message.includes("is not signed by the application owner: publisherNames: ")
  )
    return;
  const offset = message.indexOf(marker);
  if (offset < 0) return;
  try {
    const verifier: unknown = JSON.parse(message.slice(offset + marker.length));
    if (verifier && typeof verifier === "object" && "Status" in verifier && verifier.Status === 0)
      return "windows_publisher_mismatch";
  } catch {
    // Without the pinned verifier's structured status, keep the ordinary download failure.
  }
}
