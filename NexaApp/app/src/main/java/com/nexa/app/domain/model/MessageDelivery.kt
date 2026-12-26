package com.nexa.app.domain.model

enum class DeliveryStatus {
    PENDING,
    SENT,
    DELIVERED,
    ACKNOWLEDGED,
    FAILED,
    FORWARDED
}

data class MessageDelivery(
    val postId: String,
    val peerId: String,
    val status: DeliveryStatus,
    val timestamp: Long = System.currentTimeMillis()
)
