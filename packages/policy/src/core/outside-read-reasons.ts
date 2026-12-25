// The names these rules answer with. No Node modules here: the phone app loads this file too.
/** A command read a named outside path in the sandbox with no network. */
export const OUTSIDE_READ_OFFLINE_REASON = "outside_read_offline";
/** A file tool read an ordinary file outside the work folders. */
export const OUTSIDE_FILE_READ_REASON = "outside_file_read";
/** One command both reads a personal folder and needs the network. */
export const OUTSIDE_READ_NETWORK_REASON = "outside_read_network_confirmation";
/** A routine started by something outside wants to read a file that looks like a key. */
export const ROUTINE_KEY_READ_CONFIRM = "routine_key_read_confirmation";
/** A private chat is about to be read for an answer that a messenger group will see. */
export const MESSENGER_GROUP_PRIVATE = "messenger_group_private_confirmation";
/** Outside files and strangers' content were both read before this network use. */
export const OUTSIDE_SHARE_REASON = "outside_share_confirmation";
/** macOS: the shared temp folder is closed in the sandbox; the private one needs no answer. */
export const USE_PRIVATE_TEMP_REASON = "use_private_temp";

export function isLocalServiceHost(host: string) {
  return /^(?:localhost|[^.]+\.localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0)$/i.test(host);
}
