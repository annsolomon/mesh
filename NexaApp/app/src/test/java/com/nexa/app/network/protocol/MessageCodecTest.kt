package com.nexa.app.network.protocol

import com.nexa.app.domain.model.Post
import org.junit.Assert.assertEquals
import org.junit.Test

class MessageCodecTest {

    @Test
    fun `encode then decode returns an equal Post`() {
        val original = Post(
            senderId = "device-123",
            content = "Hello from Nexa",
            latitude = 12.34,
            longitude = 56.78,
            ttl = 4,
            hopCount = 1
        )
        val bytes = MessageCodec.encode(original)
        val decoded = MessageCodec.decode(bytes)
        assertEquals(original, decoded)
    }

    @Test
    fun `decode ignores unknown fields for forward compatibility`() {
        val json = """{"id":"x","senderId":"s","content":"c","timestamp":1,
            "ttl":5,"hopCount":0,"version":1,"futureField":"ignored"}"""
        val decoded = MessageCodec.decode(json.encodeToByteArray())
        assertEquals("c", decoded.content)
    }

    @Test
    fun `null location round-trips as null, not zero`() {
        val original = Post(senderId = "s", content = "no location")
        val decoded = MessageCodec.decode(MessageCodec.encode(original))
        assertEquals(null, decoded.latitude)
        assertEquals(null, decoded.longitude)
    }
}
