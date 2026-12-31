import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearGithubInstallationTokenCache,
  createGithubClientFactory,
} from "../src/github/client.js";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

type Stub = { calls: string[]; tokens: string[]; mints: () => number };

function stubGithub(expiresInMs: () => number): Stub {
  const calls: string[] = [];
  const tokens: string[] = [];
  const fetchStub = async (
    input: unknown,
    init?: { method?: string; headers?: Record<string, string> | Headers },
  ) => {
    const url = String(
      typeof input === "string" ? input : ((input as { url?: string })?.url ?? input),
    );
    const method = init?.method ?? "GET";
    const raw = init?.headers as Record<string, string> | Headers | undefined;
    const value =
      raw instanceof Headers
        ? raw.get("authorization")
        : ((raw?.authorization ?? raw?.Authorization) as string | undefined);
    if (value) tokens.push(value);
    calls.push(`${method} ${url.replace("https://api.github.com", "")}`);
    const body = url.includes("access_tokens")
      ? {
          token: `ghs_${calls.filter((call) => call.includes("access_tokens")).length}`,
          expires_at: new Date(Date.now() + expiresInMs()).toISOString(),
        }
      : url.endsWith("/installation")
        ? { id: 7 }
        : { id: 42, name: "app", owner: { login: "acme" }, default_branch: "main" };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  vi.stubGlobal("fetch", fetchStub);
  return {
    calls,
    tokens,
    mints: () => calls.filter((call) => call.includes("access_tokens")).length,
  };
}

const config = (githubAppId: string) => ({ githubAppId, githubAppPrivateKey: privateKey }) as never;

describe("repository installation token reuse", () => {
  let stub: Stub;

  beforeEach(() => {
    clearGithubInstallationTokenCache();
    stub = stubGithub(() => 3_600_000);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("mints once for repeated clients of the same repository", async () => {
    const factory = createGithubClientFactory(config("111"));
    for (let attempt = 0; attempt < 3; attempt += 1) await factory(99, 42);
    expect(stub.mints()).toBe(1);
  });

  it("keeps a separate token for each repository scope", async () => {
    const factory = createGithubClientFactory(config("111"));
    await factory(99, 42);
    await factory(99, 43);
    expect(stub.mints()).toBe(2);
    expect(stub.calls.filter((call) => call.includes("access_tokens"))).toEqual([
      "POST /app/installations/99/access_tokens",
      "POST /app/installations/99/access_tokens",
    ]);
  });

  it("never shares a token between GitHub App identities", async () => {
    const first = await createGithubClientFactory(config("111"))(99, 42);
    await first.rest.repos.getContent({ owner: "acme", repo: "app", path: ".facility.yml" });
    const second = await createGithubClientFactory(config("222"))(99, 42);
    await second.rest.repos.getContent({ owner: "acme", repo: "app", path: ".facility.yml" });
    // A cache key without the app id would serve identity 111's token to identity 222.
    const used = stub.tokens.filter((value) => value.includes("ghs_"));
    expect(stub.mints()).toBe(2);
    expect(new Set(used).size).toBe(2);
  });

  it("mints again when the cached token is inside the skew window", async () => {
    clearGithubInstallationTokenCache();
    stub = stubGithub(() => 30_000);
    const factory = createGithubClientFactory(config("111"));
    await factory(99, 42);
    await factory(99, 42);
    expect(stub.mints()).toBe(2);
  });

  it("still mints for an installation-scoped client", async () => {
    const factory = createGithubClientFactory(config("111"));
    const client = await factory(99, null);
    await client.rest.repos.getContent({ owner: "acme", repo: "app", path: ".facility.yml" });
    expect(stub.calls.some((call) => call.includes("access_tokens"))).toBe(true);
  });

  it("evicts the oldest entry when the cache is full of unexpired tokens", async () => {
    const factory = createGithubClientFactory(config("111"));
    for (let repoId = 1; repoId <= 256; repoId += 1) {
      await factory(99, repoId);
    }
    expect(stub.mints()).toBe(256);

    // 257th unexpired entry must evict repo 1 (oldest).
    await factory(99, 257);
    expect(stub.mints()).toBe(257);

    // Requesting repo 257 hits cache; requesting repo 1 must re-mint.
    await factory(99, 257);
    expect(stub.mints()).toBe(257);
    await factory(99, 1);
    expect(stub.mints()).toBe(258);
  });
});
