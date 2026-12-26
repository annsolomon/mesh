package com.nexa.app.domain.security

import com.nexa.app.domain.model.Post

/**
 * The exact string a device signs. MUST stay byte-identical to
 * backend/src/lib/crypto.js → canonicalPostPayload.
 */
object CanonicalPayload {
    const val PREFIX = "nexa-post-v1"
    fun of(post: Post): String = "$PREFIX|${post.id}|${post.senderId}|${post.timestamp}|${post.content}"
}
