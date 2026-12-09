/** Deep links the page acts on. Each channel holds its newest link until the page takes it. */
export function createPageLinks({ links, send, reveal, window }) {
  const pending = new Map();
  const found = (value) => value !== null && value !== undefined;
  const deliver = (win = window()) => {
    for (const [channel, value] of pending) if (send(win, channel, value)) pending.delete(channel);
  };
  return {
    deliver,
    fromArgs(argv) {
      for (const link of links) {
        const value = link.fromArgs(argv);
        if (found(value)) pending.set(link.channel, value);
      }
    },
    fromUrl(raw, only = null) {
      for (const link of links) {
        if (only && link.channel !== only) continue;
        const value = link.fromUrl(raw);
        if (!found(value)) continue;
        pending.set(link.channel, value);
        reveal();
        deliver();
        return true;
      }
      return false;
    },
  };
}
