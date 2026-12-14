import { IdSchema } from "@pibot/protocol-base";
import { z } from "zod";

const kind = z.enum(["ssh", "wsl"]);
const address = z.string().trim().min(1).max(320);
const fingerprint = z.string().regex(/^SHA256:[a-zA-Z0-9+/]{43}$/);
const endpoint = z.strictObject({ kind, address });
const id = z.strictObject({ id: IdSchema });
export const WorkLocationFailureSchema = z.enum([
  "invalid_address",
  "ssh_missing",
  "wsl_missing",
  "unknown_host",
  "host_changed",
  "login_required",
  "offline",
  "unsupported",
  "asset_unavailable",
  "install_failed",
  "local_only",
  "busy",
  "capacity",
]);
export const WorkLocationStageSchema = z.enum(["checking", "installing", "connecting"]);
export const WorkLocationViewSchema = z.strictObject({
  kind,
  enabled: z.boolean(),
  platform: z.enum(["darwin", "linux"]),
  state: z.enum(["connecting", "online", "offline"]),
  failure: WorkLocationFailureSchema.optional(),
});
const result = z.discriminatedUnion("ok", [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({
    ok: z.literal(false),
    reason: WorkLocationFailureSchema,
    fingerprint: fingerprint.optional(),
  }),
]);
export const WorkLocationMethods = {
  "remote.locations.discover": {
    params: z.strictObject({}),
    result: z.strictObject({
      ssh: z
        .array(
          z.strictObject({
            address,
            host: address.optional(),
            user: address.optional(),
            port: z.number().int().optional(),
          }),
        )
        .max(100),
      wsl: z.array(address).max(64),
    }),
  },
  "remote.locations.add": { params: endpoint.extend({ requestId: IdSchema }), result },
  "remote.locations.trust": {
    params: z.strictObject({ address, fingerprint }),
    result,
  },
  "remote.locations.act": {
    params: id.extend({
      action: z.enum(["connect", "disconnect", "remove"]),
      removeFiles: z.boolean().optional(),
    }),
    result,
  },
};
export const WorkLocationEvents = {
  "remote.locations.progress": z.strictObject({
    requestId: IdSchema,
    stage: WorkLocationStageSchema,
  }),
};
