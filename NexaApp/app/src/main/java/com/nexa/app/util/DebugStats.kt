package com.nexa.app.util

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update

data class DebugSnapshot(
    val messagesSent: Int = 0,
    val messagesReceived: Int = 0,
    val messagesForwarded: Int = 0,
    val duplicatesIgnored: Int = 0,
    val messagesRejected: Int = 0,
    val lastTransferAt: Long? = null,
    val lastEvent: String = "idle"
)

/**
 * Process-wide counters backing the required debug/observability panel
 * (spec section 14). Intentionally NOT persisted to Room -- it describes
 * the current session's networking activity, whereas durable state
 * (posts, delivery records) lives in the database.
 */
class DebugStats {
    private val _snapshot = MutableStateFlow(DebugSnapshot())
    val snapshot: StateFlow<DebugSnapshot> = _snapshot

    fun onPostCreated() {
        _snapshot.update { it.copy(lastEvent = "local post created") }
    }

    fun onMessageSent(postId: String, toPeerId: String) {
        _snapshot.update {
            it.copy(
                messagesSent = it.messagesSent + 1,
                lastTransferAt = System.currentTimeMillis(),
                lastEvent = "sent ${short(postId)} -> ${short(toPeerId)}"
            )
        }
    }

    fun onMessageReceived(postId: String, fromPeerId: String) {
        _snapshot.update {
            it.copy(
                messagesReceived = it.messagesReceived + 1,
                lastTransferAt = System.currentTimeMillis(),
                lastEvent = "received ${short(postId)} <- ${short(fromPeerId)}"
            )
        }
    }

    fun onMessageForwarded(postId: String, toPeerId: String) {
        _snapshot.update {
            it.copy(
                messagesForwarded = it.messagesForwarded + 1,
                lastTransferAt = System.currentTimeMillis(),
                lastEvent = "forwarded ${short(postId)} -> ${short(toPeerId)}"
            )
        }
    }

    fun onDuplicateIgnored(postId: String, fromPeerId: String) {
        _snapshot.update {
            it.copy(
                duplicatesIgnored = it.duplicatesIgnored + 1,
                lastEvent = "duplicate ignored ${short(postId)} from ${short(fromPeerId)}"
            )
        }
    }

    fun onMessageRejected(postId: String, reason: String) {
        _snapshot.update {
            it.copy(
                messagesRejected = it.messagesRejected + 1,
                lastEvent = "rejected ${short(postId)}: $reason"
            )
        }
    }

    /** Radio-level events (connections, failures) so they show up on the Mesh screen. */
    fun onMeshEvent(text: String) {
        _snapshot.update { it.copy(lastEvent = text) }
    }

    private fun short(s: String) = if (s.length > 8) s.take(8) + "…" else s
}
