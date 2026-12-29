import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import type { Cdp } from "../cdp.ts";
import { uploadRef } from "./actions.ts";
import { RefTable } from "./snapshot.ts";

function setup() {
  const refs = new RefTable();
  const ref = refs.ref(1);
  const document = {};
  class HTMLInputElement {
    ownerDocument = document;
    type = "file";
    isConnected = true;
  }
  const input = new HTMLInputElement();
  const writes: unknown[] = [];
  const controller = new AbortController();
  const cdp = {
    async send(method: string, params: Record<string, unknown>) {
      if (method === "DOM.resolveNode") return { object: { objectId: "target" } };
      if (method === "Runtime.callFunctionOn") {
        const field = runInNewContext(`(${params.functionDeclaration}).call(input)`, {
          document,
          HTMLInputElement,
          input,
        });
        return {
          result:
            field === undefined ? { type: "undefined" } : { type: "object", objectId: "field" },
        };
      }
      if (method === "DOM.setFileInputFiles") writes.push(params);
      return {};
    },
  } as unknown as Cdp;
  const upload = () => uploadRef(cdp, refs, ref, ["sample.txt"], controller.signal);
  return { input, writes, upload, controller };
}

it("rejects a detached upload ref even when CDP still resolves it", async () => {
  const { input, writes, upload } = setup();
  input.isConnected = false;
  await expect(upload()).rejects.toThrow("browser_ref_not_found");
  expect(writes).toHaveLength(0);
});

it("attaches only to a current input, and honors cancellation before setting files", async () => {
  const { writes, upload, controller } = setup();
  await upload();
  const next = upload();
  controller.abort();
  await expect(next).rejects.toMatchObject({ name: "AbortError" });
  expect(writes).toEqual([{ files: ["sample.txt"], objectId: "field" }]);
});
