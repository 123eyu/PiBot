import type { ImagesFunction } from "@earendil-works/pi-ai";
import { getAttributionHeaders } from "@earendil-works/pi-ai/utils/identity";
import {
  type CustomImageModel,
  type ImageApi,
  ImageContentSchema,
  MAX_ATTACHMENTS,
} from "@pibot/protocol-base";
import { z } from "zod";
import { AgentError, mapAgentError } from "../core/errors.ts";
import type { ImageUrlFetch } from "../core/types.ts";
import { isLoopbackHost } from "../network/network.ts";
import { comfyImages } from "./comfyui.ts";
import { dashscopeImages } from "./dashscope.ts";
import {
  checkedDimensions,
  geminiImageConfig,
  openAiSize,
  pixelsForRatio,
} from "./image-dimensions.ts";
import { checkedImage, imageJson, imageUsage, standardImages } from "./image-response.ts";
import { imageFromUrl } from "./image-url.ts";
import { ImageTransport, type ProviderImageResult, responseValue } from "./provider-transport.ts";
import { seedreamImages } from "./seedream.ts";
import { xaiImages } from "./xai.ts";

export type ImageWire = ImageApi | "openai-chatgpt-images" | "vertex-images";
const references = z.array(ImageContentSchema).max(MAX_ATTACHMENTS);

export function imageBase(base: string, wire: ImageWire): string {
  const url = new URL(base);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== "https:" && url.protocol !== "http:")
  )
    throw new AgentError("provider_error");
  if (wire === "codex-images") return "https://chatgpt.com/backend-api/codex";
  const pathname = url.pathname.replace(/\/+$/, "");
  if (wire === "comfyui-images") return `${url.origin}${pathname}`;
  if (wire === "seedream-images" || wire === "dashscope-images" || wire === "xai-images") {
    if (url.protocol !== "https:" && !isLoopbackHost(url.hostname))
      throw new AgentError("provider_error");
    const suffix =
      wire === "seedream-images" ? "/api/v3" : wire === "dashscope-images" ? "/api/v1" : "/v1";
    return `${url.origin}${pathname.endsWith(suffix) ? pathname : `${pathname}${suffix}`}`;
  }
  const version = wire === "google-images" ? "v1beta" : "v1";
  // An explicit version is a user contract; don't silently guess another version.
  const explicit = pathname.match(/\/(v\d+(?:alpha|beta)?)(?:\/|$)/)?.[1];
  if (
    explicit &&
    (wire === "google-images" ? !["v1", "v1beta"].includes(explicit) : explicit !== "v1")
  )
    throw new AgentError("provider_error");
  url.pathname = explicit ? pathname : `${pathname}/${version}`;
  return url.toString().replace(/\/$/, "");
}
function accountId(token: string): string {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
    );
    const parsed = z
      .object({
        "https://api.openai.com/auth": z.object({
          chatgpt_account_id: z
            .string()
            .min(1)
            .max(255)
            .regex(/^[a-zA-Z0-9_-]+$/),
        }),
      })
      .safeParse(payload);
    if (parsed.success) return parsed.data["https://api.openai.com/auth"].chatgpt_account_id;
  } catch {
    /* Invalid credential payload cannot yield an authenticated request. */
  }
  throw new AgentError("auth_failed");
}
const googleResponse = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({
          parts: z
            .array(
              z.object({
                text: z.string().max(100_000).optional(),
                thought: z.boolean().optional(),
                inlineData: z.object({ data: z.string(), mimeType: z.string() }).optional(),
              }),
            )
            .max(100),
        }),
      }),
    )
    .min(1)
    .max(1),
});

// ChatGPT plan OAuth tokens are accepted by the Responses endpoint. The image
// generation tool returns its bytes on an image_generation_call output item,
// rather than using the Images API's data[] envelope.
const responsesImageResponse = z.object({
  output: z
    .array(
      z.object({
        type: z.string().max(100),
        result: z.string().max(25_000_000).optional(),
        text: z.string().max(100_000).optional(),
      }),
    )
    .max(100),
});

// OpenAI's image-generation guide uses this supported mainline model in its
// Responses example; the selected image model remains the tool's `model`.
const CHATGPT_RESPONSES_MODEL = "gpt-6-astra";

export function imageAdapter(
  defaultWire: ImageWire,
  ports: { fetchImageUrl?: ImageUrlFetch } = {},
  models?: CustomImageModel[],
): ImagesFunction {
  return async (model, context, options) => {
    const wire =
      defaultWire === "openrouter-images" && model.api === "openrouter-chat-images"
        ? "openrouter-chat-images"
        : defaultWire;
    const openRouter = wire === "openrouter-images" || wire === "openrouter-chat-images";
    const timestamp = Date.now();
    const deadline = AbortSignal.timeout(
      Math.min(Math.max(options?.timeoutMs ?? 300_000, 1), 300_000),
    );
    try {
      const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
      signal.throwIfAborted();
      const prompt = context.input
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
      const images = context.input.filter((part) => part.type === "image");
      const base = imageBase(model.baseUrl, wire);
      const dimensions = checkedDimensions(options ?? {});
      const fetch = options?.fetch ?? globalThis.fetch;
      const success = (result: ProviderImageResult) => ({
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp,
        stopReason: "stop" as const,
        output: [
          ...(result.text ? [{ type: "text" as const, text: result.text }] : []),
          ...result.images,
        ],
        ...("usage" in result ? { usage: result.usage } : {}),
      });
      if (wire === "comfyui-images") {
        const transport = new ImageTransport(base, signal, fetch, new Headers(), undefined, true);
        return success(
          await comfyImages(
            transport,
            prompt,
            responseValue(references, images),
            models?.find((entry) => entry.id === model.id),
          ),
        );
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries({
        ...getAttributionHeaders(model, options?.identity),
        ...model.headers,
        ...options?.headers,
      }))
        if (value !== null && value !== undefined) headers.set(key, value);
      const key = options?.apiKey;
      if (openRouter && (!key || key === "pibot-keyless")) throw new AgentError("auth_failed");
      if (key && key !== "pibot-keyless") {
        if (wire === "google-images") headers.set("x-goog-api-key", key);
        else headers.set("Authorization", `Bearer ${key}`);
      }
      if (wire === "seedream-images" || wire === "dashscope-images" || wire === "xai-images") {
        if (!key || key === "pibot-keyless") throw new AgentError("auth_failed");
        const transport = new ImageTransport(base, signal, fetch, headers, ports.fetchImageUrl);
        const inputs = responseValue(references, images);
        if (wire === "seedream-images")
          return success(
            await seedreamImages(
              transport,
              model.id,
              prompt,
              inputs,
              models?.find((entry) => entry.id === model.id),
              dimensions,
            ),
          );
        if (wire === "dashscope-images")
          return success(await dashscopeImages(transport, model.id, prompt, inputs));
        return success(await xaiImages(transport, model.id, prompt, inputs));
      }
      let url: string;
      let body: BodyInit;
      // Same request without ratio/size, for a backend that rejects those fields.
      let withoutDimensions: string | undefined;
      if (wire === "google-images") {
        if (images.length > (model.id === "gemini-2.5-flash-image" ? 3 : 5))
          throw new AgentError("provider_error");
        url = `${base}/models/${encodeURIComponent(model.id)}:generateContent`;
        headers.set("Content-Type", "application/json");
        body = JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                { text: prompt },
                ...images.map((image) => ({
                  inlineData: { data: image.data, mimeType: image.mimeType },
                })),
              ],
            },
          ],
          generationConfig: {
            responseModalities: ["IMAGE", "TEXT"],
            candidateCount: 1,
            ...geminiImageConfig(dimensions),
          },
        });
      } else if (wire === "openai-chatgpt-images") {
        if (!key) throw new AgentError("auth_failed");
        url = `${base}/responses`;
        headers.set("Content-Type", "application/json");
        body = JSON.stringify({
          model: CHATGPT_RESPONSES_MODEL,
          input: [
            {
              role: "user",
              content: [
                { type: "input_text", text: prompt },
                ...images.map((image) => ({
                  type: "input_image",
                  image_url: `data:${image.mimeType};base64,${image.data}`,
                })),
              ],
            },
          ],
          tools: [
            {
              type: "image_generation",
              model: model.id,
              action: images.length ? "edit" : "generate",
              size: openAiSize(dimensions),
            },
          ],
          tool_choice: { type: "image_generation" },
        });
      } else if (wire === "codex-images") {
        if (!key) throw new AgentError("auth_failed");
        headers.set("ChatGPT-Account-ID", accountId(key));
        headers.set("originator", "pi");
        headers.set("Content-Type", "application/json");
        url = `${base}/images/${images.length ? "edits" : "generations"}`;
        body = JSON.stringify({
          model: model.id,
          prompt,
          n: 1,
          quality: "auto",
          size: openAiSize(dimensions),
          background: "auto",
          ...(images.length
            ? {
                images: images.map((image) => ({
                  image_url: `data:${image.mimeType};base64,${image.data}`,
                })),
              }
            : {}),
        });
      } else if (wire === "openrouter-chat-images") {
        url = `${base}/chat/completions`;
        headers.set("Content-Type", "application/json");
        body = JSON.stringify({
          model: model.id,
          modalities: model.output.includes("text") ? ["image", "text"] : ["image"],
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                ...images.map((image) => ({
                  type: "image_url",
                  image_url: { url: `data:${image.mimeType};base64,${image.data}` },
                })),
              ],
            },
          ],
          ...(dimensions.aspectRatio
            ? { image_config: { aspect_ratio: dimensions.aspectRatio } }
            : {}),
        });
      } else if (wire === "openrouter-images") {
        url = `${base}/images`;
        headers.set("Content-Type", "application/json");
        const shape = {
          ...(dimensions.aspectRatio ? { aspect_ratio: dimensions.aspectRatio } : {}),
          ...(dimensions.size
            ? dimensions.size.includes("x")
              ? { size: dimensions.size }
              : { resolution: dimensions.size }
            : {}),
        };
        if (Object.keys(shape).length && !images.length)
          withoutDimensions = JSON.stringify({
            model: model.id,
            prompt,
            n: 1,
            response_format: "b64_json",
          });
        body = JSON.stringify({
          model: model.id,
          prompt,
          n: 1,
          response_format: "b64_json",
          ...(images.length ? {} : shape),
          ...(images.length
            ? {
                input_references: images.map((image) => ({
                  type: "image_url",
                  image_url: { url: `data:${image.mimeType};base64,${image.data}` },
                })),
              }
            : {}),
        });
      } else {
        url = `${base}/images/${images.length ? "edits" : "generations"}`;
        // OpenAI's gpt-image models accept auto quality/size and output_format; Magpie and
        // other OpenAI-compatible gateways route across heterogeneous image backends that may
        // reject those gpt-image-specific fields with HTTP 400.
        const openAiNative = model.provider === "openai";
        // Gateways (Magpie and similar) route to backends such as Seedream that need exact pixels;
        // a backend that rejects them answers 400 (not billed) and the request is resent without.
        const gatewayDimensions: Record<string, string> =
          openAiNative || !(dimensions.size || dimensions.aspectRatio)
            ? {}
            : {
                size:
                  dimensions.size ??
                  (pixelsForRatio(dimensions.aspectRatio as string, 2560 * 1440) as string),
                ...(dimensions.aspectRatio ? { aspect_ratio: dimensions.aspectRatio } : {}),
              };
        if (images.length) {
          headers.delete("Content-Type");
          const form = new FormData();
          for (const [key, value] of Object.entries({
            model: model.id,
            prompt,
            n: "1",
            ...(openAiNative
              ? { quality: "auto", size: openAiSize(dimensions), output_format: "png" }
              : {}),
          }))
            form.set(key, value);
          const field = !openAiNative && images.length === 1 ? "image" : "image[]";
          for (const [index, image] of images.entries()) {
            const bytes = Uint8Array.from(Buffer.from(image.data, "base64"));
            const ext =
              image.mimeType === "image/jpeg" ? "jpg" : image.mimeType.split("/")[1] || "png";
            form.append(
              field,
              new Blob([bytes], { type: image.mimeType }),
              openAiNative ? `reference-${index}` : `reference-${index}.${ext}`,
            );
          }
          body = form;
        } else {
          headers.set("Content-Type", "application/json");
          if (Object.keys(gatewayDimensions).length)
            withoutDimensions = JSON.stringify({ model: model.id, prompt, n: 1 });
          body = JSON.stringify({
            model: model.id,
            prompt,
            n: 1,
            ...(openAiNative
              ? { quality: "auto", size: openAiSize(dimensions), output_format: "png" }
              : gatewayDimensions),
          });
        }
      }
      let response = await fetch(url, {
        method: "POST",
        headers,
        body,
        signal,
        redirect: "error",
      });
      if (response.status === 400 && withoutDimensions) {
        await response.body?.cancel();
        response = await fetch(url, {
          method: "POST",
          headers,
          body: withoutDimensions,
          signal,
          redirect: "error",
        });
      }
      const value = await imageJson(response, signal, undefined, openRouter);
      let result: ProviderImageResult;
      if (wire === "google-images") {
        const parsed = googleResponse.safeParse(value);
        if (!parsed.success) throw new AgentError("provider_error");
        const parts = parsed.data.candidates[0]?.content.parts ?? [];
        const outputs = parts.flatMap((part) =>
          !part.thought && part.inlineData
            ? [checkedImage(part.inlineData.data, part.inlineData.mimeType)]
            : [],
        );
        if (!outputs.length || outputs.length > 5) throw new AgentError("provider_error");
        const textParts = parts.filter((part) => !part.thought).map((part) => part.text ?? "");
        if (textParts.reduce((total, text) => total + text.length, 0) > 100_000)
          throw new AgentError("provider_error");
        result = {
          images: outputs,
          text: textParts.join(""),
        };
      } else if (wire === "openai-chatgpt-images") {
        const parsed = responsesImageResponse.safeParse(value);
        if (!parsed.success) throw new AgentError("provider_error");
        const outputs = parsed.data.output.flatMap((part) =>
          part.type === "image_generation_call" && part.result ? [checkedImage(part.result)] : [],
        );
        if (!outputs.length || outputs.length > 5) throw new AgentError("provider_error");
        const text = parsed.data.output
          .filter((part) => part.type === "output_text")
          .map((part) => part.text ?? "")
          .join("");
        result = { images: outputs, text };
      } else if (wire === "openrouter-chat-images") {
        const parsed = z
          .object({
            choices: z
              .array(
                z.object({
                  message: z.object({
                    content: z.string().nullish(),
                    images: z
                      .array(
                        z.object({
                          image_url: z.object({ url: z.string() }),
                        }),
                      )
                      .min(1)
                      .max(MAX_ATTACHMENTS),
                  }),
                }),
              )
              .length(1),
            usage: z.unknown().optional(),
          })
          .safeParse(value);
        const message = parsed.data?.choices[0]?.message;
        if (!message) throw new AgentError("provider_error");
        result = {
          images: message.images.map(({ image_url }) => {
            const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/u.exec(
              image_url.url,
            );
            if (!match?.[2]) throw new AgentError("provider_error");
            return checkedImage(match[2], match[1]);
          }),
          text: message.content ?? "",
          usage: imageUsage(parsed.data?.usage),
        };
      } else
        result = await standardImages(value, (link) =>
          imageFromUrl(link, {
            providerOrigin: new URL(base).origin,
            providerHeaders: headers,
            providerFetch: fetch,
            fetchPublic: ports.fetchImageUrl,
            signal,
          }),
        );
      // The complete response has been decoded and validated. Brain retains its paid bytes,
      // then enforces cancellation before any workspace export or follow-up action.
      return success(result);
    } catch (error) {
      const code = options?.signal?.aborted
        ? "aborted"
        : deadline.aborted
          ? "image_timeout"
          : mapAgentError(error);
      return {
        api: model.api,
        provider: model.provider,
        model: model.id,
        timestamp,
        output: [],
        stopReason: code === "aborted" ? "aborted" : "error",
        errorMessage: code,
      };
    }
  };
}
