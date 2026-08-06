import { io } from "socket.io-client";
import { API_BASE } from "./api.js";

// One shared socket for the whole app session.
export const socket = io(API_BASE, { autoConnect: false });

// Without these, a failed/blocked connection fails completely silently —
// no console error, nothing — which looks exactly like "sync just doesn't
// work" with no clue why. These make that visible.
socket.on("connect_error", (err) => {
  console.error("[socket] connect_error:", err.message);
});
socket.on("connect", () => {
  console.log("[socket] connected:", socket.id);
});
socket.on("disconnect", (reason) => {
  console.warn("[socket] disconnected:", reason);
});
