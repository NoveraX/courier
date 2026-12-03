/**
 * The key a user's own topics carry: HMAC-SHA-256 of who they are, in hex,
 * under the cluster's secret — alike on every replica that shares it — or
 * under a key a handler without replicas draws for itself; a handler with
 * replicas and no secret is refused. A connection's key, as a channel's
 * `.topic()` reads it, is refused to a connection of no one with 4401, and
 * on a handler that reads no user as its configuration's fault; where no
 * handler admits a connection, each stands in as a user of its own.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { identityKeyerOf, topicConnectionOf } from "../src/adapter/ws-identity-key";
import { createMemoryBus } from "../src/realtime/memory-bus";
import { standInConnection } from "../src/realtime/ws/served-topic";

const SECRET = "0123456789abcdef0123456789abcdef";
const HEX_KEY = /^[0-9a-f]{64}$/;
const byUser = (meta: Record<string, unknown>) => meta.userId as string;

describe("the key a user's topics carry", () => {
  it("is HMAC-SHA-256 of the user under the cluster's secret, in hex, never the user", async () => {
    const keyOf = identityKeyerOf({ identity: byUser, cluster: { secret: SECRET } }, "test");

    const key = await keyOf?.("user-42");

    const hmac = createHmac("sha256", SECRET).update("courier:ws:identity:user-42");
    expect(key).toBe(hmac.digest("hex"));
    expect(key).toMatch(HEX_KEY);
  });

  it("is the same on every replica that shares the secret, and another under another secret", async () => {
    const bus = createMemoryBus();
    const [a, b] = ["a", "b"].map((name) =>
      identityKeyerOf(
        { identity: byUser, pubsub: bus.replica(name), cluster: { secret: SECRET } },
        "test",
      ),
    );
    const elsewhere = identityKeyerOf(
      { identity: byUser, cluster: { secret: "f".repeat(32) } },
      "test",
    );

    expect(await a?.("ada")).toBe(await b?.("ada"));
    expect(await a?.("ada")).not.toBe(await a?.("bob"));
    expect(await elsewhere?.("ada")).not.toBe(await a?.("ada"));
  });

  it("is made under a key a handler without replicas or a secret draws for itself", async () => {
    const [one, two] = [1, 2].map(() => identityKeyerOf({ identity: byUser }, "test"));

    const key = await one?.("ada");

    expect(key).toMatch(HEX_KEY);
    expect(await one?.("ada")).toBe(key);
    expect(await two?.("ada")).not.toBe(key);
  });

  it("is not made for a handler that reads no user", () => {
    expect(identityKeyerOf({ cluster: { secret: SECRET } }, "test")).toBeUndefined();
  });

  it("refuses a handler with replicas and no secret, naming the fix, and a secret too short", () => {
    const pubsub = createMemoryBus().replica("a");

    expect(() => identityKeyerOf({ identity: byUser, pubsub }, "createWSHandler")).toThrow(
      expect.objectContaining({
        code: "IDENTITY_SECRET_REQUIRED",
        message: expect.stringContaining("cluster: { secret }"),
      }),
    );
    expect(() =>
      identityKeyerOf({ identity: byUser, cluster: { secret: "short" } }, "createWSHandler"),
    ).toThrow(expect.objectContaining({ code: "CLUSTER_SECRET_INVALID" }));
  });
});

describe("a connection as a channel's topic key reads it", () => {
  const byAny = () => "ada";

  it("is its user's key", () => {
    const connection = topicConnectionOf({ readIdentity: byAny, identityKey: "a".repeat(64) });

    expect(connection.identity).toBe("a".repeat(64));
  });

  it("refuses a connection of no one with 4401", () => {
    const connection = topicConnectionOf({ readIdentity: byAny, identityKey: undefined });

    expect(() => connection.identity).toThrow(
      expect.objectContaining({
        name: "AuthError",
        code: 4401,
        message: "A personal channel needs a signed-in connection",
      }),
    );
  });

  it("is the configuration's fault on a handler that reads no user, naming the fix", () => {
    const connection = topicConnectionOf({ readIdentity: undefined, identityKey: undefined });

    expect(() => connection.identity).toThrow(
      expect.objectContaining({
        code: "IDENTITY_NOT_CONFIGURED",
        message: expect.stringContaining("identity: (meta) => meta.userId"),
      }),
    );
  });

  it("stands in as a user of its own where no handler admits it, the same each time it is read", () => {
    const [one, two] = [standInConnection(), standInConnection()];

    expect(one.identity).toMatch(HEX_KEY);
    expect(one.identity).toBe(one.identity);
    expect(two.identity).not.toBe(one.identity);
  });
});
