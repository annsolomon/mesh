package com.nexa.app.presentation.components

import com.nexa.app.data.local.entity.SyncState
import com.nexa.app.data.remote.PostDto
import com.nexa.app.domain.repository.LocalPost
import java.time.Instant

/** Where a post came from — shown to users so nothing is presented as something it isn't. */
enum class Origin { CLOUD, MESH_RECEIVED, THIS_PHONE }

/** One row in any feed, whether it came from the cloud or from the phone's own mesh store. */
data class FeedItem(
    val id: String,
    val authorName: String,
    val handle: String,
    val authorId: String?,
    val verified: Boolean,
    val unclaimed: Boolean,
    val content: String,
    val createdAt: Long,
    val place: String?,
    val mediaUrl: String?,
    val viaMesh: Boolean,
    val hopCount: Int,
    val signature: String,
    val topic: String,
    val severity: String,
    val signalSuggested: Boolean,
    val likes: Int = 0,
    val replies: Int = 0,
    val liked: Boolean = false,
    val bookmarked: Boolean = false,
    val caseId: String? = null,
    val isDemo: Boolean = false,
    val origin: Origin,
    val syncState: String? = null,
    val syncError: String? = null,
    /** COMPANY, NGO, GOVERNMENT, REPRESENTATIVE… when the post was written as an account. */
    val accountKind: String? = null,
    /** Written by the account's Industry AI and published unedited. */
    val aiDrafted: Boolean = false,
)

fun parseTime(iso: String): Long = runCatching { Instant.parse(iso).toEpochMilli() }.getOrDefault(0L)

fun PostDto.toItem() = FeedItem(
    id = id,
    authorName = author.name.ifBlank { author.handle },
    handle = author.handle,
    authorId = author.id,
    verified = author.verified,
    unclaimed = author.unclaimed,
    content = content,
    createdAt = parseTime(createdAt),
    place = place,
    mediaUrl = mediaUrl,
    viaMesh = viaMesh,
    hopCount = hopCount,
    signature = signature,
    topic = lens.topic,
    severity = lens.severity,
    signalSuggested = lens.signalSuggested,
    likes = counts.likes,
    replies = counts.replies,
    liked = viewer.liked,
    bookmarked = viewer.bookmarked,
    caseId = caseId,
    isDemo = isDemo,
    origin = Origin.CLOUD,
    accountKind = author.account?.kind,
    aiDrafted = author.aiDrafted,
)

fun LocalPost.toItem(myHandle: String?) = FeedItem(
    id = post.id,
    authorName = post.authorLabel ?: if (isLocalOrigin) "You" else "Nearby device",
    handle = if (isLocalOrigin && myHandle != null) myHandle else "mesh_" + post.senderId.takeLast(4),
    authorId = null,
    verified = false,
    unclaimed = !isLocalOrigin,
    content = post.content,
    createdAt = post.timestamp,
    place = post.place,
    mediaUrl = null,
    viaMesh = !isLocalOrigin,
    hopCount = post.hopCount,
    signature = signatureState,
    topic = topic,
    severity = severity,
    signalSuggested = signalSuggested,
    origin = if (isLocalOrigin) Origin.THIS_PHONE else Origin.MESH_RECEIVED,
    syncState = syncState,
    syncError = syncError,
)

fun relativeTime(ms: Long, now: Long = System.currentTimeMillis()): String {
    if (ms <= 0) return ""
    val s = (now - ms) / 1000
    return when {
        s < 45 -> "now"
        s < 3600 -> "${s / 60}m"
        s < 86_400 -> "${s / 3600}h"
        s < 7 * 86_400 -> "${s / 86_400}d"
        else -> java.text.SimpleDateFormat("d MMM", java.util.Locale.getDefault()).format(java.util.Date(ms))
    }
}

fun pretty(enumName: String): String = enumName.replace('_', ' ').lowercase().replaceFirstChar { it.uppercase() }

fun isQueued(item: FeedItem) = item.syncState == SyncState.PENDING
