import { buildAckStanza } from "@whiskeysockets/baileys";

type StanzaNode = { tag: string; attrs: Record<string, string>; content?: unknown };
type AckSocket = {
  ws: { on(event: string, listener: (node: StanzaNode) => void): unknown; off(event: string, listener: (node: StanzaNode) => void): unknown };
  sendNode(node: ReturnType<typeof buildAckStanza>): Promise<void>;
  authState: { creds: { me?: { id?: string } | null } };
};

/**
 * WhatsApp is moving contacts' statuses (stories) to a top-level <status>
 * stanza. Baileys 7.0.0-rc14 has no handler for it, so it is never acked:
 * the server then HOLDS BACK every new message for that chip (connected but
 * deaf; messages arrive hours later with their original time) and ~50 min
 * later ends the stream with "Stream Errored (ack)" class=status.
 * We only ack it — same ack WhatsApp Web sends, no error code (a nack would
 * keep it pending), and the status is not read or shown.
 * Upstream fix (not released yet): WhiskeySockets/Baileys PR #2883.
 * Returns a function that removes the listener.
 */
export function ackTopLevelStatusStanzas(
  socket: AckSocket,
  onError: (error: unknown) => void,
): () => void {
  const listener = (node: StanzaNode) => {
    if (node?.tag !== "status" || !node.attrs?.id || !node.attrs.from) return;
    const stanza = buildAckStanza(node as never, undefined, socket.authState.creds.me?.id ?? "");
    void socket.sendNode(stanza).catch(onError);
  };
  socket.ws.on("CB:status", listener);
  return () => { socket.ws.off("CB:status", listener); };
}
