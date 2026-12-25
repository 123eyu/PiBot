/**
 * Tests start Pi Bot with Chromium's `--use-mock-keychain`, so that macOS asks nobody about the
 * keychain. The background holds the keys and is a process of its own: without the switch it opened
 * the real keychain all the same. Every process this one starts gets it, if this one was given it.
 *
 * Read from the arguments, never from `app.commandLine`: a macOS window always sets the switch for
 * itself there (index.ts), and a background with a mock keychain cannot read the person's saved keys.
 */
export function mockKeychainArgument(argv: readonly string[]): string[] {
  return argv.includes("--use-mock-keychain") ? ["--use-mock-keychain"] : [];
}
