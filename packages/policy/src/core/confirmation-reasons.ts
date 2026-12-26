export const GIT_CONFIGURATION_CONFIRMATION_REASON = "git_configuration_confirmation_required";
export const GIT_HOOK_CONFIRMATION_REASON = "git_hook_confirmation_required";
export const GIT_HOOKS_PATH_CONFIRMATION_REASON = "git_hooks_path_confirmation_required";
export const OUTSIDE_WRITE_REASON = "outside_workplace_write";
/**
 * Maintainers 2026-11-14: a local-network target (router page, device on the LAN) is asked each time,
 * per target and task; never remembered, preauthorized or answered by YOLO.
 */
export const PRIVATE_NETWORK_REASON = "private_network_confirmation";
/**
 * Owner decision 2026-11-24: a Bot marked `confirmEverySend` asks before each outward send. No
 * grant, connection consent, routine pre-approval or YOLO answers it, and it is never remembered.
 */
export const BOT_SEND_CONFIRMATION_REASON = "bot_send_confirmation";

export const WINDOWS_READ_ONLY = "windows_read_only";
export const WINDOWS_FILE_READ_CONFIRMATION = "windows_file_read_confirmation";
export const WINDOWS_ORDINARY_COMMAND = "windows_ordinary_command";
export const WINDOWS_REQUIRES_APPROVAL = "windows_requires_approval";

/** The person must confirm the directory for this dispatch. */
export const DISPATCH_FOLDER_CONFIRM = "dispatch_folder_confirmation";
export const DISPATCH_MODEL_CONFIRM = "dispatch_model_confirmation";

/**
 * Owner decision 2026-12-22: listing or searching the home folder, a folder above it or a disk
 * root asks every time ("主目录和根目录都要先问我"). It sends the names of everything there to the
 * model, which the person did not point it at; nothing remembered, no routine consent, standing
 * grant or YOLO answers it, so the card offers no "always".
 */
export const BROAD_LISTING_CONFIRM = "broad_listing_confirmation";

/**
 * Owner decision 2026-12-23: a file in a personal folder (Desktop, Documents, Downloads, …) that
 * the person did not name is asked about, and the card offers to remember the folder it is in
 * ("第一次问、可以记住这个文件夹"). Only that remembered folder answers it later, for reading; no
 * YOLO, routine consent, round or batch answer does.
 */
export const PERSONAL_FILE_READ_CONFIRM = "personal_file_read_confirmation";

/**
 * Replacing what the person typed into a field themselves asks every time, for that field and
 * value only: nothing remembered, no YOLO, routine consent, round or batch answer covers it.
 */
export const PERSON_VALUE_CONFIRM = "person_value_confirmation";

/**
 * Buying, sending or submitting once more what already went out for an earlier message asks every
 * time, for that one press: nothing remembered, no YOLO, routine consent, round or batch answer.
 */
export const REPEAT_PRESS_CONFIRM = "repeat_press_confirmation";

/**
 * Sending, submitting, buying or deleting in an app, in a run another Bot or somebody outside
 * started and the person's own words did not ask for: asks every time, for that one step.
 */
export const OUTWARD_STEP_CONFIRM = "outward_step_confirmation";

/**
 * A script or interpreter started in a task given by voice asks every time: what it does can't be
 * read from the command, and a message must not go out by voice without a card.
 */
export const SPOKEN_SCRIPT_CONFIRM = "spoken_task_script";

/** A security settings change requires an explicit answer to its own card. */
export const SETTINGS_SECURITY_CONFIRM = "settings_security_confirm";
/** Importing, removing or creating a language pack always asks on its own card. */
export const LANGUAGE_PACK_CONFIRM = "language_pack_confirm";

/** A raised Jev review is never answered by a broader remembered consent or YOLO. */
export const JEV_REVIEW_REASON = "jev_review_recommended";
/** Optional Jev auto-allow for explicitly whitelisted, low-risk operations. */
export const JEV_AUTO_ALLOW_REASON = "jev_auto_allowed";

/** Project-scoped Docker invocation (no host mounts, no privileged mode, no docker.sock). */
export const DOCKER_PROJECT_SAFE_REASON = "docker_project_confirmation";
