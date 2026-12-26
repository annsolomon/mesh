package com.nexa.app.data.local.entity

import androidx.room.Entity
import androidx.room.PrimaryKey

/** Sync states for posts held on the phone (own posts and posts received over the mesh). */
object SyncState {
    const val PENDING = "PENDING"     // not yet uploaded to the cloud
    const val SYNCED = "SYNCED"       // cloud accepted it (or already had it)
    const val REJECTED = "REJECTED"   // cloud refused it (e.g. failed signature) — never retried
}

@Entity(tableName = "posts")
data class PostEntity(
    @PrimaryKey val postId: String,
    val senderId: String,
    val content: String,
    val timestamp: Long,
    val latitude: Double?,
    val longitude: Double?,
    val ttl: Int,
    val hopCount: Int,
    val version: Int,
    val signature: String?,
    /** True if this device authored the post; false if it arrived from a peer. */
    val isLocalOrigin: Boolean,
    val receivedAt: Long,
    // ── v2 ──
    val authorLabel: String? = null,
    val publicKey: String? = null,
    val place: String? = null,
    val topic: String = "GENERAL",
    val severity: String = "LOW",
    val intent: String = "OBSERVATION",
    val signalSuggested: Boolean = false,
    /** UNSIGNED | SIGNED_INTACT (tampered posts are never stored). */
    val signatureState: String = "UNSIGNED",
    /** Nearby endpoint the post arrived from (null for own posts). */
    val receivedFrom: String? = null,
    val syncState: String = SyncState.PENDING,
    val syncError: String? = null,
)
