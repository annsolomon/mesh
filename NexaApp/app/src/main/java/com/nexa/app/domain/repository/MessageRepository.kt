package com.nexa.app.domain.repository

import com.nexa.app.domain.model.Device
import com.nexa.app.domain.model.MessageDelivery
import com.nexa.app.domain.model.Post
import kotlinx.coroutines.flow.Flow

/** A post held on this phone plus what the phone knows about it. */
data class LocalPost(
    val post: Post,
    val isLocalOrigin: Boolean,
    val topic: String,
    val severity: String,
    val signalSuggested: Boolean,
    val signatureState: String,
    val syncState: String,
    val syncError: String?,
    val receivedFrom: String?,
)

/**
 * The single seam between "application logic" and "local storage".
 * Nothing above this interface knows whether posts live in Room, a flat
 * file, or anything else -- and nothing above it knows about Bluetooth.
 */
interface MessageRepository {
    fun observeMyPosts(): Flow<List<Post>>
    fun observeReceivedPosts(): Flow<List<Post>>
    fun observeAllPosts(): Flow<List<Post>>
    fun observeLocalFeed(): Flow<List<LocalPost>>
    fun observePendingUploads(): Flow<Int>

    suspend fun createLocalPost(content: String, latitude: Double?, longitude: Double?, place: String? = null): Post

    /** Stores a post that was already published to the cloud directly (e.g. with an image). */
    suspend fun storePublishedPost(post: Post)

    /**
     * Idempotent ingestion of a post that arrived from a peer.
     * Returns true if this was newly stored, false if it was a duplicate
     * (or failed verification) and was therefore ignored.
     */
    suspend fun ingestIncomingPost(post: Post, fromPeerId: String): Boolean

    suspend fun hasPost(postId: String): Boolean

    /** Posts worth offering to a newly connected peer (newest first). */
    suspend fun postsForRelay(since: Long, limit: Int): List<Post>
    suspend fun getLocal(postId: String): LocalPost?

    suspend fun recordDelivery(delivery: MessageDelivery)

    suspend fun upsertDevice(device: Device)
    fun observeKnownDevices(): Flow<List<Device>>
}
