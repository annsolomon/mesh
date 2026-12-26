package com.nexa.app.network

import com.nexa.app.domain.model.Post
import com.nexa.app.network.protocol.MessageCodec
import com.nexa.app.util.DebugStats
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * Implements the MVP's "simple store-and-forward" relay (spec section 6):
 * whenever a message is stored (local origin OR freshly received from a
 * peer), it is offered to every OTHER currently-connected peer, unless
 * TTL is exhausted or hop count is at the configured limit.
 *
 * Deliberately naive per spec: no routing table, no flooding suppression
 * beyond "don't send back to whoever we got it from" -- the receiving
 * device's own duplicate check (MessageRepository.ingestIncomingPost) is
 * what actually makes repeated flooding harmless and idempotent, so a
 * peer that already has a message simply drops the re-send rather than
 * us needing to know in advance whether it has it.
 */
class RelayEngine(
    private val discovery: PeerDiscovery,
    private val transport: Transport,
    private val debugStats: DebugStats,
    private val scope: CoroutineScope
) {

    /**
     * @param excludeEndpointId when this call is itself a forward of a
     *   message that arrived from a peer, pass that peer's endpoint id so
     *   we don't immediately bounce it straight back to them.
     */
    fun offerToPeers(post: Post, excludeEndpointId: String? = null) {
        if (post.ttl <= 0 || post.hopCount >= Post.MAX_HOP_COUNT) return

        val outgoing = post.copy(hopCount = post.hopCount + 1, ttl = post.ttl - 1)
        val targets = discovery.peers.value.filter {
            it.state == PeerConnectionState.CONNECTED && it.endpointId != excludeEndpointId
        }
        val isForward = excludeEndpointId != null

        targets.forEach { peer ->
            scope.launch {
                val bytes = MessageCodec.encode(outgoing)
                transport.send(peer.endpointId, bytes)
                if (isForward) {
                    debugStats.onMessageForwarded(post.id, peer.peerId)
                } else {
                    debugStats.onMessageSent(post.id, peer.peerId)
                }
            }
        }
    }

    /**
     * Catch-up for a peer that just connected: offers it the posts this phone holds, so a post
     * written while nobody was around still spreads when someone arrives. Each post obeys the
     * same TTL / hop limits; the receiver drops anything it already has (id-based dedupe).
     */
    fun offerBacklog(endpointId: String, posts: List<Post>) {
        val eligible = posts.filter { it.ttl > 0 && it.hopCount < Post.MAX_HOP_COUNT }
        if (eligible.isEmpty()) return
        val peerId = discovery.peers.value.firstOrNull { it.endpointId == endpointId }?.peerId ?: endpointId
        scope.launch {
            eligible.forEach { post ->
                val outgoing = post.copy(hopCount = post.hopCount + 1, ttl = post.ttl - 1)
                transport.send(endpointId, MessageCodec.encode(outgoing))
                debugStats.onMessageForwarded(post.id, peerId)
            }
        }
    }
}
