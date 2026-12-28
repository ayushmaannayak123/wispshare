import { io } from "socket.io-client";
import { API_BASE } from "./api.js";

// One shared socket for the whole app session.
// Reconnect quickly after a server restart (start at 0.5s, back off to 3s max).
export const socket = io(API_BASE, {
  autoConnect: false,
  reconnectionDelay: 500,
  reconnectionDelayMax: 3000,
});

if (import.meta.env.DEV) {
  socket.on("connect_error", (err) => console.error("[socket] connect_error:", err.message));
  socket.on("connect", () => console.log("[socket] connected:", socket.id));
  socket.on("disconnect", (reason) => console.warn("[socket] disconnected:", reason));
}

// emit() that resolves with the server's ack (or { ok:false, error:"timeout" }).
export function request(event, payload, timeoutMs = 20000) {
  return new Promise((resolve) => {
    socket.timeout(timeoutMs).emit(event, payload, (err, res) => resolve(err ? { ok: false, error: "timeout" } : res));
  });
}
