package com.nexa.app.data.local.entity

import androidx.room.Entity
import androidx.room.PrimaryKey

/**
 * Durable queue for cloud work created while offline (signals, likes, bookmarks).
 * `id` doubles as the idempotency key the server deduplicates on.
 */
@Entity(tableName = "outbox")
data class OutboxEntity(
    @PrimaryKey val id: String,
    /** SIGNAL | ACTION */
    val kind: String,
    /** JSON body understood by POST /api/v1/sync/push */
    val payload: String,
    val attempts: Int = 0,
    val nextAttemptAt: Long = 0,
    val lastError: String? = null,
    val createdAt: Long = System.currentTimeMillis(),
)

/** Last good server response per screen, so the app is readable with no connection. */
@Entity(tableName = "feed_cache")
data class FeedCacheEntity(
    @PrimaryKey val key: String,
    val json: String,
    val updatedAt: Long,
)
