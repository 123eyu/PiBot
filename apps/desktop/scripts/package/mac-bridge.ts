const BUNDLE_ID = "app.pibot.desktop";
// Certificate extensions Apple uses in default designated requirements.
const APPLE_DEVELOPMENT_CA = "certificate 1[field.1.2.840.113635.100.6.2.1]";
const DEVELOPER_ID_CA = "certificate 1[field.1.2.840.113635.100.6.2.6]";
const DEVELOPER_ID_LEAF = "certificate leaf[field.1.2.840.113635.100.6.1.13]";

export interface SigningIdentity {
  hash: string;
  name: string;
}

/**
 * 0.2.0 and earlier were signed with an Apple Development certificate, and Squirrel.Mac only
 * installs an update that satisfies the running app's designated requirement, which names that
 * certificate. 0.2.1 shipped its update zip as a one-time bridge with a designated requirement
 * that accepts either the old certificate or our team's Developer ID. Release verification checks
 * that notarized builds from 0.2.2 onward still satisfy `bridge` so 0.2.1 installs can update in
 * place.
 */
export function bridgeRequirements(bridge: SigningIdentity, developerId: SigningIdentity) {
  const team = /\(([A-Z0-9]{10})\)$/.exec(developerId.name)?.[1];
  if (!team) throw new Error(`No team ID in the Developer ID identity name: ${developerId.name}`);
  if (!bridge.name.startsWith("Apple Development:"))
    throw new Error(
      `The bridge identity must be the Apple Development certificate older releases were signed with, not ${bridge.name}`,
    );
  const old = `certificate leaf[subject.CN] = "${bridge.name}" and ${APPLE_DEVELOPMENT_CA} /* exists */`;
  const notarized = `${DEVELOPER_ID_CA} /* exists */ and ${DEVELOPER_ID_LEAF} /* exists */ and certificate leaf[subject.OU] = "${team}"`;
  return {
    /** What an already installed old release demands of an update. */
    legacy: `identifier "${BUNDLE_ID}" and anchor apple generic and ${old}`,
    /** What the 0.2.1 bridge build demands of the next update: the old certificate or our Developer ID. */
    bridge: `identifier "${BUNDLE_ID}" and anchor apple generic and (${old} or ${notarized})`,
  };
}
