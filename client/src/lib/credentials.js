// Where the browser keeps a room's tokens.
// - Owner token (proves you created the room): localStorage, so it survives
//   closing the tab. Lets you delete the room and skip your own password.
// - Access token (proves you know the password): sessionStorage, gone when
//   the tab closes.
// Storage can be blocked (private mode, strict settings), so every access is guarded.

function read(storage, key) {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function write(storage, key, value) {
  try {
    if (value) storage.setItem(key, value);
    else storage.removeItem(key);
  } catch {
    // Storage unavailable: the token simply lasts for this page view.
  }
}

export const getOwnerToken = (roomId) => read(localStorage, `wisp:owner:${roomId}`);
export const setOwnerToken = (roomId, token) => write(localStorage, `wisp:owner:${roomId}`, token);
export const getAccessToken = (roomId) => read(sessionStorage, `wisp:token:${roomId}`);
export const setAccessToken = (roomId, token) => write(sessionStorage, `wisp:token:${roomId}`, token);
