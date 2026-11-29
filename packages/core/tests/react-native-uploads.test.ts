/**
 * A form an app sends from React Native goes whole, or is refused before
 * it is sent.
 *
 * A form names a file on the device by where it is — React Native's
 * `{ uri, name, type }`, or an expo-file-system `File`, a native object
 * whose `uri`, `name` and `type` are getters of its class's — or holds its
 * bytes, as a `Blob`. React Native's networking, its XMLHttpRequest and
 * React Native's own fetch built on it, reads a file from the `uri` a part
 * holds as its own, as `getParts()` copies a part's own properties alone,
 * and drops a `Blob` from a form: Android leaves it out of the request it
 * sends and fails the call, iOS sends it empty. Android sends no file of no
 * type, and fails the call before sending anything. expo/fetch reads a
 * part's bytes, and refuses a file named by its `uri` alone. An
 * expo-file-system `File` sent through XMLHttpRequest reached the server
 * empty, or not at all; so did a `Blob` in an upload that reported its
 * progress; a file of no type never left Android; and a call kept within its
 * origin refused the `File`, which expo/fetch reads.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createCaller } from "../src/caller";
import { courier, defineApi } from "../src/define/index";
import type { UploadProgress } from "../src/http-client/types";
import {
  type AppFetch,
  asReactNative,
  ExpoFile,
  ExpoFormData,
  NativeBlob,
} from "./helpers/react-native";
import { type ReceivedRequest, startUpstream, type Upstream } from "./helpers/upstream";

const { endpoint } = courier();
const UNSUPPORTED = { name: "ConfigurationError", code: "FORM_PART_UNSUPPORTED" };
/* A photo's first bytes, and more of them. */
const PHOTO = Uint8Array.from({ length: 2048 }, (_, at) =>
  at < 4 ? ([0xff, 0xd8, 0xff, 0xe0][at] ?? 0) : at % 251,
);
let directory = "";
let api: Upstream | undefined;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), "courier-react-native-uploads-"));
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await api?.close();
  api = undefined;
});

/* A file the app wrote on the device, by its path. */
function written(name: string, bytes: Uint8Array = PHOTO): string {
  const path = join(directory, name);
  writeFileSync(path, bytes);
  return path;
}

/* The API: it answers every form it is sent. */
async function storing(): Promise<Upstream> {
  return startUpstream((_request, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"stored":true}');
  });
}

function caller(upstream: Upstream) {
  return createCaller(
    defineApi({
      baseURL: upstream.url,
      endpoints: { upload: endpoint.post("upload").variables<FormData>().response<unknown>() },
    }),
  );
}

/* An app's form, React Native's as Expo patches it; the DOM's type knows no file on the device. */
function formOf(...parts: Array<[name: string, value: unknown, filename?: string]>): FormData {
  vi.stubGlobal("FormData", ExpoFormData);
  const form = new ExpoFormData();
  for (const [name, value, filename] of parts) form.append(name, value, filename);
  return form as unknown as FormData;
}

/** A part of a form as the server read it. */
interface ReceivedPart {
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Buffer;
}

/* The parts of the form a request carried, each with its headers and its bytes. */
function partsOf(request: ReceivedRequest | undefined): ReceivedPart[] {
  const boundary = /boundary=([^;]+)/.exec(String(request?.headers["content-type"]))?.[1];
  if (request === undefined || boundary === undefined) throw new Error("no form reached the API");
  const marker = Buffer.from(`--${boundary}`);
  const parts: ReceivedPart[] = [];
  for (let at = request.body.indexOf(marker); at !== -1; ) {
    const next = request.body.indexOf(marker, at + marker.length);
    if (next === -1) break;
    const part = request.body.subarray(at + marker.length + 2, next - 2);
    const split = part.indexOf("\r\n\r\n");
    const lines = part.subarray(0, split).toString("utf8").split("\r\n");
    const headers = Object.fromEntries(
      lines.map((line) => [
        line.slice(0, line.indexOf(":")),
        line.slice(line.indexOf(":") + 1).trim(),
      ]),
    );
    parts.push({ headers, body: part.subarray(split + 4) });
    at = next;
  }
  return parts;
}

/* A part naming its field, the file's name and its type, as both of an app's ways write one. */
function filePart(field: string, filename: string, type: string, bytes: Uint8Array): ReceivedPart {
  return {
    headers: {
      "content-disposition": `form-data; name="${field}"; filename="${filename}"`,
      "content-type": type,
    },
    body: Buffer.from(bytes),
  };
}

function textPart(field: string, text: string): ReceivedPart {
  return {
    headers: { "content-disposition": `form-data; name="${field}"` },
    body: Buffer.from(text),
  };
}

describe.each<AppFetch>(["expo", "expo-with-react-native-fetch"])(
  "a form holding an expo-file-system File, in an app whose fetch is %s's",
  (fetch) => {
    it("goes through XMLHttpRequest with the file's bytes, its name and its type", async () => {
      api = await storing();
      asReactNative(fetch);
      const form = formOf(
        ["file", new ExpoFile(written("photo.jpg"))],
        ["caption", "On the beach"],
      );

      const stored = await caller(api).upload(form);

      expect(stored).toEqual({ stored: true });
      expect(partsOf(api.received[0])).toEqual([
        filePart("file", "photo.jpg", "image/jpeg", PHOTO),
        textPart("caption", "On the beach"),
      ]);
    });

    it("goes so when the call reports its upload, counted", async () => {
      api = await storing();
      asReactNative(fetch);
      const heard: UploadProgress[] = [];
      const form = formOf(["file", new ExpoFile(written("photo.jpg"))]);

      await caller(api).upload.with({ onUploadProgress: (progress) => heard.push(progress) })(form);

      expect(partsOf(api.received[0])).toEqual([
        filePart("file", "photo.jpg", "image/jpeg", PHOTO),
      ]);
      expect(heard.at(-1)?.transferredBytes).toBe(api.received[0]?.body.byteLength);
    });

    it("names the type of a file whose type the device does not know application/octet-stream", async () => {
      api = await storing();
      asReactNative(fetch);
      const form = formOf(["file", new ExpoFile(written("scan.bin"))]);

      await caller(api).upload(form);

      expect(partsOf(api.received[0])).toEqual([
        filePart("file", "scan.bin", "application/octet-stream", PHOTO),
      ]);
    });
  },
);

describe("a form holding an expo-file-system File, in an app whose fetch is expo/fetch", () => {
  it("goes with expo/fetch, which reads the file's bytes, when the call is kept within its origin", async () => {
    api = await storing();
    asReactNative("expo");
    const form = formOf(["file", new ExpoFile(written("photo.jpg"))]);

    const stored = await caller(api).upload.with({ withinOrigin: true })(form);

    expect(stored).toEqual({ stored: true });
    expect(partsOf(api.received[0])).toEqual([filePart("file", "photo.jpg", "image/jpeg", PHOTO)]);
  });

  it("goes with expo/fetch beside a Blob, which XMLHttpRequest would drop, and both arrive", async () => {
    api = await storing();
    asReactNative("expo");
    const form = formOf(
      ["file", new ExpoFile(written("photo.jpg"))],
      ["note", new NativeBlob(["hello — café ✓"], { type: "text/plain" }), "note.txt"],
    );

    await caller(api).upload(form);

    expect(partsOf(api.received[0])).toEqual([
      filePart("file", "photo.jpg", "image/jpeg", PHOTO),
      filePart("note", "note.txt", "text/plain", new TextEncoder().encode("hello — café ✓")),
    ]);
  });
});

describe("a form holding a Blob, in an app whose fetch is expo/fetch", () => {
  it("goes with expo/fetch when the call reports its upload, which then goes uncounted", async () => {
    api = await storing();
    asReactNative("expo");
    const heard = vi.fn();
    const form = formOf(["note", new NativeBlob(["hello"], { type: "text/plain" }), "note.txt"]);

    const stored = await caller(api).upload.with({ onUploadProgress: heard })(form);

    expect(stored).toEqual({ stored: true });
    expect(partsOf(api.received[0])).toEqual([
      filePart("note", "note.txt", "text/plain", new TextEncoder().encode("hello")),
    ]);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("a form holding a Blob, in an app whose fetch is React Native's own under Expo", () => {
  it.each([
    ["sent as it is", {}],
    ["reporting its upload", { onUploadProgress: () => undefined }],
  ])(
    "is refused before it is sent, %s, as React Native drops a Blob from a form",
    async (_, options) => {
      api = await storing();
      asReactNative("expo-with-react-native-fetch");
      const form = formOf(["note", new NativeBlob(["hello"], { type: "text/plain" }), "note.txt"]);

      const call = caller(api).upload.with(options)(form);

      await expect(call).rejects.toMatchObject(UNSUPPORTED);
      expect(api.received).toEqual([]);
    },
  );
});

describe.each<AppFetch>(["expo", "expo-with-react-native-fetch"])(
  "a form holding React Native's { uri, name } of no type, in an app whose fetch is %s's",
  (fetch) => {
    it.each([
      ["names none", { name: "scan.bin" }],
      ["names an empty one", { name: "scan.bin", type: "" }],
    ])(
      "goes through XMLHttpRequest under application/octet-stream when it %s, as Android sends no file of none",
      async (_, named) => {
        api = await storing();
        asReactNative(fetch);
        const form = formOf(["file", { uri: pathToFileURL(written("scan.bin")).href, ...named }]);

        const stored = await caller(api).upload(form);

        expect(stored).toEqual({ stored: true });
        expect(partsOf(api.received[0])).toEqual([
          filePart("file", "scan.bin", "application/octet-stream", PHOTO),
        ]);
      },
    );
  },
);

describe("a form holding React Native's { uri, name, type }, in an app whose fetch is expo/fetch", () => {
  const named = () => ({
    uri: pathToFileURL(written("photo.jpg")).href,
    name: "photo.jpg",
    type: "image/jpeg",
  });

  it("goes through XMLHttpRequest as it is", async () => {
    api = await storing();
    asReactNative("expo");
    const form = formOf(["file", named()]);

    await caller(api).upload(form);

    expect(partsOf(api.received[0])).toEqual([filePart("file", "photo.jpg", "image/jpeg", PHOTO)]);
  });

  it("is refused before it is sent beside a Blob, which no way of the app's sends with it", async () => {
    api = await storing();
    asReactNative("expo");
    const form = formOf(
      ["file", named()],
      ["note", new NativeBlob(["hello"], { type: "text/plain" }), "note.txt"],
    );

    const call = caller(api).upload(form);

    await expect(call).rejects.toMatchObject(UNSUPPORTED);
    expect(api.received).toEqual([]);
  });

  it("is refused before it is sent by a call that reads its answer as it comes", async () => {
    api = await storing();
    asReactNative("expo");
    const form = formOf(["file", named()]);

    const call = caller(api).upload.with({ stream: true })(form);

    await expect(call).rejects.toMatchObject(UNSUPPORTED);
    expect(api.received).toEqual([]);
  });
});
