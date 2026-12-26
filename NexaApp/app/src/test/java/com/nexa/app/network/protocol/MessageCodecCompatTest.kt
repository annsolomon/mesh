package com.nexa.app.network.protocol

import com.nexa.app.domain.model.Post
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MessageCodecCompatTest {
    @Test
    fun `new optional fields round-trip`() {
        val p = Post(senderId = "s", content = "c", signature = "sig", authorLabel = "Maya", publicKey = "pk", place = "Lower Crossing")
        assertEquals(p, MessageCodec.decode(MessageCodec.encode(p)))
    }

    @Test
    fun `payload from a v0_1 phone decodes with null new fields`() {
        val json = """{"id":"x","senderId":"s","content":"c","timestamp":1,"ttl":5,"hopCount":0,"version":1,"signature":"unsigned"}"""
        val p = MessageCodec.decode(json.encodeToByteArray())
        assertNull(p.authorLabel)
        assertNull(p.publicKey)
        assertNull(p.place)
    }

    @Test(expected = IllegalArgumentException::class)
    fun `oversized payload is refused before parsing`() {
        MessageCodec.decode(ByteArray(MessageCodec.MAX_PAYLOAD_BYTES + 1) { 'a'.code.toByte() })
    }
}
