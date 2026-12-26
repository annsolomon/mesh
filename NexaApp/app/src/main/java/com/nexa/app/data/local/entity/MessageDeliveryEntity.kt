package com.nexa.app.data.local.entity

import androidx.room.Entity

@Entity(tableName = "message_deliveries", primaryKeys = ["postId", "peerId", "timestamp"])
data class MessageDeliveryEntity(
    val postId: String,
    val peerId: String,
    val status: String,
    val timestamp: Long
)
