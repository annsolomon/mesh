package com.nexa.app.network.nearby

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat

/**
 * Exactly the runtime permissions Nearby Connections needs on each Android version.
 * `required` must all be granted for the mesh to start; `optional` is requested but never blocks it.
 */
object MeshPermissions {
    fun required(): List<String> = when {
        Build.VERSION.SDK_INT >= 33 -> listOf(
            Manifest.permission.BLUETOOTH_SCAN,
            Manifest.permission.BLUETOOTH_ADVERTISE,
            Manifest.permission.BLUETOOTH_CONNECT,
            Manifest.permission.NEARBY_WIFI_DEVICES,
        )
        Build.VERSION.SDK_INT >= 31 -> listOf(
            Manifest.permission.BLUETOOTH_SCAN,
            Manifest.permission.BLUETOOTH_ADVERTISE,
            Manifest.permission.BLUETOOTH_CONNECT,
            Manifest.permission.ACCESS_FINE_LOCATION,
        )
        else -> listOf(Manifest.permission.ACCESS_FINE_LOCATION)
    }

    /** Helps some Android 13+ builds find older phones over Bluetooth; never required. */
    fun optional(): List<String> =
        if (Build.VERSION.SDK_INT >= 33) listOf(Manifest.permission.ACCESS_FINE_LOCATION) else emptyList()

    fun toRequest(): Array<String> = (required() + optional()).toTypedArray()

    fun missing(context: Context): List<String> = required().filter {
        ContextCompat.checkSelfPermission(context, it) != PackageManager.PERMISSION_GRANTED
    }

    fun label(permission: String): String = when (permission) {
        Manifest.permission.BLUETOOTH_SCAN -> "Nearby devices (scan)"
        Manifest.permission.BLUETOOTH_ADVERTISE -> "Nearby devices (advertise)"
        Manifest.permission.BLUETOOTH_CONNECT -> "Nearby devices (connect)"
        Manifest.permission.NEARBY_WIFI_DEVICES -> "Nearby Wi-Fi devices"
        Manifest.permission.ACCESS_FINE_LOCATION -> "Precise location"
        else -> permission.substringAfterLast('.')
    }

    /** Android 12 and older can't scan for Bluetooth devices while system Location is off. */
    val needsLocationServices: Boolean get() = Build.VERSION.SDK_INT <= 32
}
