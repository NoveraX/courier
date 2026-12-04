/**
 * How a log line names a client's address: by a tag that is the same for
 * one address all through a process, tells addresses apart, and does not
 * give the address back.
 */
import { describe, expect, it, vi } from "vitest";

import { addressTag } from "../../src/logger/address-tag";

/* The tags of a process that draws `secret`, from a module of its own. Under a secret drawn at
   random, about one tag in seven hundred holds "db8" or "2001" by chance; under a known one, its
   tag is known. */
async function tagsUnder(secret: string): Promise<typeof addressTag> {
  vi.resetModules();
  vi.doMock("../../src/utils/random-id", () => ({ randomId: () => secret }));
  try {
    return (await import("../../src/logger/address-tag")).addressTag;
  } finally {
    vi.doUnmock("../../src/utils/random-id");
  }
}

describe("addressTag", () => {
  it("names an address by eight hex digits, the same each time in one process", () => {
    const tag = addressTag("203.0.113.7");

    expect(tag).toMatch(/^[0-9a-f]{8}$/);
    expect(addressTag("203.0.113.7")).toBe(tag);
  });

  it("tells addresses apart", () => {
    const tags = new Set(
      Array.from({ length: 256 }, (_, host) => addressTag(`198.51.100.${host}`)),
    );

    expect(tags.size).toBe(256);
  });

  it("does not give the address back, in whole or in part", async () => {
    const tag = (await tagsUnder("1b4e28ba-2fa1-41d2-883f-0016d3cca427"))("2001:db8::1");

    expect(tag).toMatch(/^[0-9a-f]{8}$/);
    expect(tag).not.toContain("2001");
    expect(tag).not.toContain("db8");
  });

  it("names an address otherwise under another secret, as on another replica or after a restart", async () => {
    const one = await tagsUnder("1b4e28ba-2fa1-41d2-883f-0016d3cca427");
    const another = await tagsUnder("6f9619ff-8b86-4011-b42d-00c04fc964ff");

    expect(another("2001:db8::1")).not.toBe(one("2001:db8::1"));
  });
});
