package com.nexa.app.domain.model

data class Device(
    val deviceId: String,
    val displayName: String,
    val lastSeen: Long = System.currentTimeMillis()
)
