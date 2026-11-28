/**
 * A page's XMLHttpRequest reads every part of a form itself: a page's
 * bundle hands it the body as it is, copying nothing.
 */
import { describe, expect, it } from "vitest";

import { networkForm } from "../../../src/browser/utils/network-form";

describe("a page's body sent through XMLHttpRequest", () => {
  it("goes as it is, a form or not", () => {
    const form = new FormData();
    form.append("note", new Blob(["hello"], { type: "text/plain" }), "note.txt");
    form.append("photo", { uri: "file:///photo.jpg" } as unknown as Blob);

    expect(networkForm(form)).toBe(form);
    expect(networkForm("hello")).toBe("hello");
  });
});
