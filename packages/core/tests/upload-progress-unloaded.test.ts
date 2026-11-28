/**
 * Progress betters an upload and never decides it. Where XMLHttpRequest
 * would report it and the code that sends through it does not load — a
 * deployment took its chunk away, a policy kept it out — an upload goes as
 * any body does, said once, and no retry runs for the missing code. A React
 * Native form naming a file on the device by its `uri` alone goes no other
 * way under expo/fetch, which refuses one: it is refused once, saying why.
 * An expo-file-system `File`, whose bytes expo/fetch reads, goes with it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { createCaller } from "../src/caller";
import { defineApi } from "../src/define/api";
import { courier } from "../src/define/courier";
import { defineMiddleware } from "../src/middleware";
import { isUnrepeatable } from "../src/utils/unrepeatable";

vi.mock("../src/utils/xhr-request", () => {
  throw new Error("Failed to fetch dynamically imported module");
});

const { endpoint } = courier();
let attempts = 0;
/* Inside the endpoint's retry policy: counts each attempt it makes. */
const counted = defineMiddleware("counted", "wrap", async (_ctx, next) => {
  attempts += 1;
  return next();
});

function api() {
  return defineApi({
    name: "files",
    baseURL: "https://api.example.com",
    endpoints: {
      upload: endpoint
        .post("files")
        .variables<FormData>()
        .use(counted)
        .retry({ limit: 2, delay: 1, backoff: "fixed", retryOn: ["network"], mutations: true }),
    },
  });
}

/** FormData as Expo patches it: it lists its entries, a device file among them as appended. */
class ExpoFormData {
  readonly parts: Array<[string, unknown]> = [];
  append(name: string, value: unknown): void {
    this.parts.push([name, value]);
  }
  entries(): IterableIterator<[string, unknown]> {
    return this.parts[Symbol.iterator]();
  }
}

/** expo-file-system's File, as a form part has it: its `uri` a getter of its class's, its bytes read by `bytes()`. */
class ExpoFile {
  get uri(): string {
    return "file:///photo.jpg";
  }
  get name(): string {
    return "photo.jpg";
  }
  get type(): string {
    return "image/jpeg";
  }
  async bytes(): Promise<Uint8Array> {
    return new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  attempts = 0;
});

describe("an upload whose progress reporting did not load", () => {
  it("goes as any body does, said once for two uploads, and is sent once each", async () => {
    const sent = vi.fn(async () => Response.json({ stored: true }));
    vi.stubGlobal("XMLHttpRequest", class {});
    vi.stubGlobal("fetch", sent);
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const form = () => {
      const data = new FormData();
      data.append("note", new Blob(["hello"], { type: "text/plain" }), "note.txt");
      return data;
    };
    const caller = createCaller(api());

    await caller.upload.with({ onUploadProgress: () => undefined })(form());
    await caller.upload.with({ onUploadProgress: () => undefined })(form());

    expect(sent).toHaveBeenCalledTimes(2);
    expect(attempts).toBe(2);
    const said = warned.mock.calls.filter((args) =>
      args.join(" ").includes("progress reporting did not load"),
    );
    expect(said).toHaveLength(1);
  });

  it("refuses a React Native form naming a file on the device, once", async () => {
    const sent = vi.fn();
    vi.stubGlobal("navigator", { product: "ReactNative" });
    vi.stubGlobal("XMLHttpRequest", class {});
    vi.stubGlobal("FormData", ExpoFormData);
    vi.stubGlobal("fetch", sent);
    const form = new ExpoFormData();
    form.append("photo", { uri: "file:///photo.jpg", name: "photo.jpg", type: "image/jpeg" });

    const refused = await createCaller(api())
      .upload(form as unknown as FormData)
      .catch((error: unknown) => error);

    expect(refused).toMatchObject({ code: "MODULE_NOT_LOADED" });
    expect(String(refused)).toContain("the code that sends a device's file did not load");
    expect(isUnrepeatable(refused)).toBe(true);
    expect(attempts).toBe(1);
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends a React Native form holding an expo-file-system File with the app's fetch", async () => {
    /* Made first: Node's Response is built on the streams React Native lacks. */
    const answer = Response.json({ stored: true });
    const sent = vi.fn(async () => answer);
    vi.stubGlobal("ReadableStream", undefined);
    vi.stubGlobal("navigator", { product: "ReactNative" });
    vi.stubGlobal("XMLHttpRequest", class {});
    vi.stubGlobal("FormData", ExpoFormData);
    vi.stubGlobal("fetch", sent);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const form = new ExpoFormData();
    form.append("photo", new ExpoFile());

    await createCaller(api()).upload(form as unknown as FormData);

    expect(sent).toHaveBeenCalledOnce();
    expect(attempts).toBe(1);
  });

  it("refuses an expo-file-system File where the app's fetch is React Native's own, once", async () => {
    /* React Native's own fetch, the whatwg-fetch polyfill, marks itself so. */
    const sent = Object.assign(vi.fn(), { polyfill: true });
    vi.stubGlobal("navigator", { product: "ReactNative" });
    vi.stubGlobal("XMLHttpRequest", class {});
    vi.stubGlobal("FormData", ExpoFormData);
    vi.stubGlobal("fetch", sent);
    const form = new ExpoFormData();
    form.append("photo", new ExpoFile());

    const refused = await createCaller(api())
      .upload(form as unknown as FormData)
      .catch((error: unknown) => error);

    expect(refused).toMatchObject({ code: "MODULE_NOT_LOADED" });
    expect(isUnrepeatable(refused)).toBe(true);
    expect(attempts).toBe(1);
    expect(sent).not.toHaveBeenCalled();
  });
});
