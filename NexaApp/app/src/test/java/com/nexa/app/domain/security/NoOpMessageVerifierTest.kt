package com.nexa.app.domain.security

import com.nexa.app.domain.model.Post
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NoOpMessageVerifierTest {
    private val verifier = NoOpMessageVerifier()

    @Test
    fun `accepts a structurally valid post`() {
        val post = Post(senderId = "a", content = "hi", ttl = 3, hopCount = 1)
        assertTrue(verifier.verify(post))
    }

    @Test
    fun `rejects blank content`() {
        val post = Post(senderId = "a", content = "", ttl = 3, hopCount = 1)
        assertFalse(verifier.verify(post))
    }

    @Test
    fun `rejects blank senderId`() {
        val post = Post(senderId = "", content = "hi", ttl = 3, hopCount = 1)
        assertFalse(verifier.verify(post))
    }

    @Test
    fun `rejects hopCount beyond the configured max`() {
        val post = Post(senderId = "a", content = "hi", ttl = 3, hopCount = Post.MAX_HOP_COUNT + 1)
        assertFalse(verifier.verify(post))
    }

    @Test
    fun `rejects ttl above the configured default`() {
        val post = Post(senderId = "a", content = "hi", ttl = Post.DEFAULT_TTL + 1, hopCount = 0)
        assertFalse(verifier.verify(post))
    }
}
