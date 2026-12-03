/**
 * A channel keyed by its subscriber's user on the mock server, which admits
 * no one: each socket stands in as a user of its own, so the channel's
 * topic is keyed as a server keys a user's — the same on every subscription
 * of the socket, another on another socket's, which a broadcast on one
 * never reaches.
 */
import { courier, defineApi, defineGroup } from "@noverax/courier/define";
import { decodeMessage, encodeMessage, type WSMessage } from "@noverax/courier/internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { z } from "zod";

import { createAutoMockServer } from "../src/auto/create-auto-server";
import { admit } from "./helpers/admit";

const { channel } = courier();
const Said = z.object({ text: z.string() });
const ASKED = "shop.chat.inbox";
const PERSONAL = /^shop\.chat\.inbox#"[0-9a-f]{64}"$/;

function chatApi() {
  return defineApi({
    name: "shop",
    baseURL: "http://placeholder.invalid",
    groups: {
      chat: defineGroup({
        prefix: "chat",
        endpoints: {
          inbox: channel
            .send(Said)
            .response<string>()
            .topic((_, connection) => connection.identity)
            .implement(() => ({ onMessage() {} })),
        },
      }),
    },
  });
}

const running: Array<{ stop(): Promise<void> }> = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const server of running.splice(0)) await server.stop();
});

async function serve() {
  const server = createAutoMockServer({
    source: chatApi(),
    port: 0,
    log: false,
    overrides: (mock) => {
      mock("chat", "inbox")
        .inState("Started")
        .channel(() => ({ onMessage() {} }));
    },
  });
  running.push(server);
  const { url } = await server.start();
  return url.replace(/^http/, "ws");
}

async function open(url: string): Promise<{ socket: WebSocket; frames: WSMessage[] }> {
  const socket = new WebSocket(url);
  sockets.push(socket);
  await admit(socket);
  const frames: WSMessage[] = [];
  socket.on("message", (raw) => frames.push(decodeMessage(raw.toString())));
  return { socket, frames };
}

function subscribe(socket: WebSocket, id: string): void {
  socket.send(encodeMessage({ type: "subscribe", id, topic: ASKED }));
}

const servedOf = (frames: WSMessage[], id: string) =>
  frames.find((f) => f.type === "renamed" && f.id === id)?.payload;

describe("a channel keyed by its subscriber's user, on the mock", () => {
  it("keys each socket's subscriptions as a user of its own, on a topic of the socket alone", async () => {
    const base = await serve();
    const [ada, bob] = [await open(`${base}/chat/inbox`), await open(`${base}/chat/inbox`)];

    subscribe(ada.socket, "1");
    subscribe(bob.socket, "1");
    await vi.waitFor(() => {
      expect(servedOf(ada.frames, "1")).toMatch(PERSONAL);
      expect(servedOf(bob.frames, "1")).toMatch(PERSONAL);
    });
    subscribe(ada.socket, "2");
    await vi.waitFor(() => expect(servedOf(ada.frames, "2")).toBe(servedOf(ada.frames, "1")));
    expect(servedOf(bob.frames, "1")).not.toBe(servedOf(ada.frames, "1"));
    await vi.waitFor(() =>
      expect(bob.frames.find((f) => f.type === "subscribed" && f.id === "1")?.topic).toBe(
        servedOf(bob.frames, "1"),
      ),
    );
  });
});
