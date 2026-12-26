package com.nexa.app.network

import com.nexa.app.domain.model.Post
import com.nexa.app.util.DebugStats
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Pure-JVM tests for RelayEngine's store-and-forward rules using fake
 * PeerDiscovery/Transport -- no Android framework or real radio needed.
 * Dispatchers.Unconfined makes the internally-launched coroutines run
 * synchronously so assertions can be made immediately.
 */
private class FakeDiscovery(initial: List<PeerInfo>) : PeerDiscovery {
    override val peers = MutableStateFlow(initial)
    override fun start() {}
    override fun stop() {}
}

private class FakeTransport : Transport {
    val sent = mutableListOf<Pair<String, ByteArray>>()
    override fun send(endpointId: String, payload: ByteArray) {
        sent += endpointId to payload
    }
    override fun onPayloadReceived(listener: (String, ByteArray) -> Unit) {}
}

class RelayEngineTest {

    private fun peer(id: String, state: PeerConnectionState) = PeerInfo(id, id, "Peer-$id", state)

    private fun engineWith(vararg peers: PeerInfo): Pair<RelayEngine, FakeTransport> {
        val transport = FakeTransport()
        val engine = RelayEngine(
            FakeDiscovery(peers.toList()), transport, DebugStats(), CoroutineScope(Dispatchers.Unconfined)
        )
        return engine to transport
    }

    @Test
    fun `offers a fresh post to every connected peer`() {
        val (engine, transport) = engineWith(
            peer("B", PeerConnectionState.CONNECTED),
            peer("C", PeerConnectionState.CONNECTED)
        )
        engine.offerToPeers(Post(senderId = "A", content = "hi"))
        assertEquals(2, transport.sent.size)
    }

    @Test
    fun `does not relay back to the peer the message arrived from (A to B to C, not back to A)`() {
        val (engine, transport) = engineWith(
            peer("A", PeerConnectionState.CONNECTED),
            peer("C", PeerConnectionState.CONNECTED)
        )
        engine.offerToPeers(Post(senderId = "A", content = "hi"), excludeEndpointId = "A")
        assertEquals(1, transport.sent.size)
        assertEquals("C", transport.sent.first().first)
    }

    @Test
    fun `does not relay once TTL is exhausted`() {
        val (engine, transport) = engineWith(peer("B", PeerConnectionState.CONNECTED))
        engine.offerToPeers(Post(senderId = "A", content = "hi", ttl = 0))
        assertTrue(transport.sent.isEmpty())
    }

    @Test
    fun `does not relay once hop count limit is reached`() {
        val (engine, transport) = engineWith(peer("B", PeerConnectionState.CONNECTED))
        engine.offerToPeers(Post(senderId = "A", content = "hi", hopCount = Post.MAX_HOP_COUNT))
        assertTrue(transport.sent.isEmpty())
    }

    @Test
    fun `only offers to peers that are actually connected, not merely discovered`() {
        val (engine, transport) = engineWith(
            peer("B", PeerConnectionState.DISCOVERED),
            peer("C", PeerConnectionState.CONNECTED)
        )
        engine.offerToPeers(Post(senderId = "A", content = "hi"))
        assertEquals(1, transport.sent.size)
        assertEquals("C", transport.sent.first().first)
    }

    @Test
    fun `backlog goes only to the newly connected peer and respects hop limits`() {
        val (engine, transport) = engineWith(
            peer("B", PeerConnectionState.CONNECTED),
            peer("C", PeerConnectionState.CONNECTED)
        )
        val fresh = Post(senderId = "A", content = "written while alone")
        val exhausted = Post(senderId = "A", content = "too far", hopCount = Post.MAX_HOP_COUNT)
        val expired = Post(senderId = "A", content = "no ttl", ttl = 0)
        engine.offerBacklog("C", listOf(fresh, exhausted, expired))
        assertEquals(1, transport.sent.size)
        assertEquals("C", transport.sent.first().first)
        val relayed = com.nexa.app.network.protocol.MessageCodec.decode(transport.sent.first().second)
        assertEquals(fresh.id, relayed.id)
        assertEquals(1, relayed.hopCount)
        assertEquals(Post.DEFAULT_TTL - 1, relayed.ttl)
    }
}
