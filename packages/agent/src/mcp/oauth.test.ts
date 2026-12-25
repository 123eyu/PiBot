import { ConnectorAuthenticationError, type ConnectorOAuthStorage } from "@pibot/protocol-base";
import { describe, expect, it, vi } from "vitest";
import { createConnectorOAuthProvider } from "./oauth.ts";

function memoryStorage(initial?: string) {
  let current = initial;
  const save = vi.fn(async (value: string) => {
    current = value;
  });
  const storage: ConnectorOAuthStorage = {
    load: async () => current,
    save,
  };
  return { storage, save, value: () => current };
}

describe("createConnectorOAuthProvider", () => {
  it("refuses to start sign-in in non-interactive mode when no tokens exist", async () => {
    const { storage, save } = memoryStorage();

    const provider = await createConnectorOAuthProvider(storage);
    expect(() => provider.discoveryState?.()).toThrow(ConnectorAuthenticationError);
    expect(save).not.toHaveBeenCalled();
  });

  it("refuses to start sign-in in non-interactive mode for partial tokenless state", async () => {
    const { storage, save } = memoryStorage(
      JSON.stringify({
        client: { client_id: "partial-client" },
        discovery: { authorization_endpoint: "https://auth.example.com/authorize" },
      }),
    );

    const provider = await createConnectorOAuthProvider(storage);
    expect(() => provider.discoveryState?.()).toThrow(ConnectorAuthenticationError);
    expect(save).not.toHaveBeenCalled();
  });

  it("exposes a fallback redirectUrl and never persists tokenless state in non-interactive mode", async () => {
    const { storage, save } = memoryStorage(
      JSON.stringify({
        tokens: {
          access_token: "access-1",
          token_type: "Bearer",
          refresh_token: "refresh-1",
        },
      }),
    );

    const provider = await createConnectorOAuthProvider(storage);
    expect(provider.redirectUrl).toBe("http://127.0.0.1/oauth/callback");
    await expect(provider.saveCodeVerifier("verifier-1")).rejects.toBeInstanceOf(
      ConnectorAuthenticationError,
    );
    await expect(
      provider.redirectToAuthorization(new URL("https://auth.example.com/authorize")),
    ).rejects.toBeInstanceOf(ConnectorAuthenticationError);

    await provider.invalidateCredentials?.("tokens");
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps intermediate state in memory during interactive auth and saves once tokens arrive", async () => {
    const { storage, save } = memoryStorage();
    const open = vi.fn(async () => undefined);

    const provider = await createConnectorOAuthProvider(storage, {
      redirectUrl: "http://127.0.0.1:43210/oauth/callback",
      state: "state-1",
      open,
    });

    await provider.saveClientInformation?.({ client_id: "client-1" });
    await provider.saveCodeVerifier("verifier-1");
    await provider.redirectToAuthorization(new URL("https://auth.example.com/authorize"));
    expect(open).toHaveBeenCalledWith("https://auth.example.com/authorize");
    expect(save).not.toHaveBeenCalled();

    await provider.saveTokens({ access_token: "access-2", token_type: "Bearer" });
    expect(save).toHaveBeenCalledTimes(1);
  });
});
