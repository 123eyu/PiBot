import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { within } from "@pibot/execution";
import { remoteEn, remoteZh } from "@pibot/remote-contract/i18n";
import type { SecretCipher } from "@pibot/secrets";
import { containerPassphrase } from "@pibot/secrets/container-passphrase";
import { z } from "zod";

const aad = Buffer.from("pibot-resident-secret-v1");
const derive = (passphrase: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      passphrase,
      salt,
      32,
      { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );

export function promptSecret(signal: AbortSignal, label: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error("passphrase_required");
  return new Promise((resolve, reject) => {
    let value = "";
    const input = process.stdin;
    const decoder = new StringDecoder("utf8");
    const cancel = () => finish(true);
    const finish = (cancelled: boolean) => {
      input.off("data", receive);
      signal.removeEventListener("abort", cancel);
      input.setRawMode(false);
      input.pause();
      process.stderr.write("\n");
      if (cancelled || !value) reject(new Error("passphrase_required"));
      else resolve(value);
    };
    const receive = (chunk: Buffer) => {
      for (const byte of chunk) {
        if (byte === 3) return finish(true);
        if (byte === 10 || byte === 13) return finish(false);
        if (byte === 8 || byte === 127) value = Array.from(value).slice(0, -1).join("");
        else if (value.length < 4096) value += decoder.write(Buffer.from([byte]));
      }
    };
    input.setRawMode(true);
    input.on("data", receive);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) return finish(true);
    process.stderr.write(label);
    input.resume();
  });
}

/** A private salt and authenticated verifier detect a wrong passphrase before any brain database
 * is opened. Every database secret gets its own random nonce and tag. No plaintext fallback. */
export async function openResidentCipher(
  root: string,
  passphrase: string | undefined,
  signal: AbortSignal,
): Promise<SecretCipher & { close(): void }> {
  const metadata = join(root, "resident-key");
  let saved: Buffer | undefined;
  try {
    const stat = await lstat(metadata);
    if (!stat.isFile() || stat.mode & 0o077 || stat.uid !== process.getuid?.() || stat.size !== 44)
      throw new Error("invalid_cipher_metadata");
    saved = await readFile(metadata);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const interactive = passphrase === undefined;
  passphrase ??= await promptSecret(signal, "主机加密口令 / Host encryption passphrase: ");
  if (!passphrase || passphrase.length > 4096) throw new Error("passphrase_required");
  if (
    interactive &&
    !saved &&
    (await promptSecret(signal, "主机加密口令 / Host encryption passphrase: ")) !== passphrase
  )
    throw new Error("passphrase_mismatch");
  const salt = saved?.subarray(0, 16) ?? randomBytes(16);
  signal.throwIfAborted();
  const key = await derive(passphrase, salt);
  let available = true;
  const encrypt = (plain: string) => {
    if (!available) throw new Error("cipher_closed");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad);
    return Buffer.concat([
      nonce,
      cipher.update(plain, "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
  };
  const decrypt = (value: Uint8Array) => {
    if (!available || value.length < 28) throw new Error("cipher_unavailable");
    const bytes = Buffer.from(value);
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(aad);
    cipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString("utf8");
  };
  try {
    if (saved) {
      if (decrypt(saved.subarray(16)) !== "") throw new Error("passphrase_invalid");
    } else {
      // Refuse to overlay a development/desktop database whose keys use a different cipher.
      try {
        await lstat(join(root, "pibot.db"));
        throw new Error("resident_existing_database");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const temporary = `${metadata}.${randomBytes(8).toString("hex")}.next`;
      try {
        const file = await open(temporary, "wx", 0o600);
        try {
          await file.writeFile(Buffer.concat([salt, encrypt("")]));
          await file.sync();
        } finally {
          await file.close();
        }
        await chmod(temporary, 0o600);
        await rename(temporary, metadata);
        const directory = await open(root, "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      } catch (error) {
        // The temporary file is not a usable verifier; remove it if creation failed.
        await unlink(temporary).catch(() => undefined);
        throw error;
      }
    }
  } catch {
    key.fill(0);
    throw new Error("passphrase_or_cipher_invalid");
  }
  return {
    isAvailable: async () => available,
    encrypt: async (plain) => encrypt(plain),
    decrypt: async (bytes) => decrypt(bytes),
    close() {
      available = false;
      key.fill(0);
    },
  };
}

/** Accept a file only in locations enforced by the shared hard protected-path boundary.
 * Do not follow an arbitrary user-provided link out of those roots or accept shared credentials. */
async function readPassphraseFile(path: string) {
  const lexical = resolve(path);
  const roots = [join(homedir(), ".config", "pibot-brain")];
  if (process.platform === "linux") roots.push("/run/secrets");
  const root = roots.find((candidate) => candidate !== lexical && within(candidate, lexical));
  if (!root) throw new Error("passphrase_file_outside_protected_directory");
  const [canonicalRoot, canonical] = await Promise.all([realpath(root), realpath(lexical)]);
  if (!within(canonicalRoot, canonical) || canonicalRoot === canonical)
    throw new Error("passphrase_file_outside_protected_directory");
  const file = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.size > 16_384 ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o077 ||
      stat.nlink !== 1
    )
      throw new Error("passphrase_file_invalid");
    const secret = (await file.readFile("utf8")).replace(/\r?\n$/, "");
    if (!secret) throw new Error("passphrase_required");
    return secret;
  } finally {
    await file.close();
  }
}

export async function takeBrainPassphrase() {
  const value = process.env.PIBOT_BRAIN_PASSPHRASE;
  const path = process.env.PIBOT_BRAIN_PASSPHRASE_FILE;
  delete process.env.PIBOT_BRAIN_PASSPHRASE;
  delete process.env.PIBOT_BRAIN_PASSPHRASE_FILE;
  if (value) {
    const secret = z.string().min(1).max(4096).safeParse(value);
    if (!secret.success) throw new Error("passphrase_required");
    return secret.data;
  }
  if (path) {
    const file = z.string().min(1).max(4096).safeParse(path);
    if (!file.success) throw new Error("passphrase_file_invalid");
    return readPassphraseFile(file.data);
  }
  return undefined;
}

/** Only the Docker entry opts in; native installations keep the interactive prompt. */
export async function generatedBrainPassphrase(root: string) {
  const secret = await containerPassphrase(root, "brain", ["resident-key", "pibot.db"]);
  if (secret.created)
    process.stdout.write(
      `${remoteZh["remote.resident.generatedPassphrase"]}\n${remoteEn["remote.resident.generatedPassphrase"]}\n${secret.value}\n`,
    );
  return secret.value;
}
