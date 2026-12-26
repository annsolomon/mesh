package com.nexa.app.presentation.mesh

import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import android.location.LocationManager
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import com.nexa.app.BuildConfig
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.nexa.app.network.nearby.MeshPermissions
import com.nexa.app.network.nearby.MeshStatus
import com.nexa.app.presentation.components.PillButton
import com.nexa.app.presentation.components.relativeTime
import com.nexa.app.presentation.theme.Nx

/** Everything that can silently stop phone-to-phone discovery, checked live. */
data class Diagnostics(
    val missingPermissions: List<String>,
    val bluetoothOn: Boolean?,
    val locationOn: Boolean?,
    val locationNeeded: Boolean,
) {
    val blocking: Boolean get() = missingPermissions.isNotEmpty() || bluetoothOn == false || (locationNeeded && locationOn == false)

    companion object {
        fun read(context: Context): Diagnostics {
            val bt = runCatching {
                ContextCompat.getSystemService(context, BluetoothManager::class.java)?.adapter?.isEnabled
            }.getOrNull()
            val loc = runCatching {
                ContextCompat.getSystemService(context, LocationManager::class.java)?.let { LocationManagerCompat.isLocationEnabled(it) }
            }.getOrNull()
            return Diagnostics(MeshPermissions.missing(context), bt, loc, MeshPermissions.needsLocationServices)
        }
    }
}

fun openSettings(context: Context, action: String) {
    runCatching { context.startActivity(Intent(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}

@Composable
fun DiagnosticsCard(
    diag: Diagnostics,
    status: MeshStatus,
    onGrant: () -> Unit,
    onBluetooth: () -> Unit,
    onLocation: () -> Unit,
    onRestart: () -> Unit,
) {
    val clipboard = LocalClipboardManager.current
    var copied by remember { mutableStateOf(false) }
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Nx.Surface)
            .border(0.6.dp, if (diag.blocking) Nx.Warn else Nx.Line, RoundedCornerShape(16.dp)).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text("Mesh checklist", style = MaterialTheme.typography.titleSmall)
        Check("Nearby permissions", diag.missingPermissions.isEmpty(),
            if (diag.missingPermissions.isEmpty()) "granted" else "missing: " + diag.missingPermissions.joinToString { MeshPermissions.label(it) })
        Check("Bluetooth", diag.bluetoothOn != false, when (diag.bluetoothOn) { true -> "on"; false -> "off — turn it on (allowed in airplane mode)"; null -> "unknown" })
        if (diag.locationNeeded) {
            Check("Location services", diag.locationOn != false, if (diag.locationOn == false) "off — Android 12 and older can't find phones without it" else "on")
        }
        Check("Advertising (visible to others)", status.advertising, if (status.advertising) "yes" else "no")
        Check("Searching for phones", status.discovering, if (status.discovering) "yes" else "no")
        status.lastEvent?.let { Text("Last: $it", style = MaterialTheme.typography.bodySmall, color = Nx.Muted) }
        status.lastError?.let {
            Text("Problem${status.lastErrorAt?.let { t -> relativeTime(t).let { r -> if (r == "now") " (just now)" else " ($r ago)" } } ?: ""}: $it", style = MaterialTheme.typography.bodySmall, color = Nx.Danger)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 4.dp)) {
            if (diag.missingPermissions.isNotEmpty()) PillButton("Grant permissions", onClick = onGrant)
            if (diag.bluetoothOn == false) PillButton("Bluetooth settings", onClick = onBluetooth)
            if (diag.locationNeeded && diag.locationOn == false) PillButton("Location settings", onClick = onLocation)
            PillButton("Restart mesh", filled = false, onClick = onRestart)
            PillButton(if (copied) "Report copied" else "Copy mesh report", filled = false) {
                clipboard.setText(AnnotatedString(meshReport(diag, status)))
                copied = true
            }
        }
        if (copied) Text("Paste the report (from both phones) to whoever is helping you.", style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
        Text(
            "Both phones need NEXA open, Bluetooth on and these checks green. Keep them within a few metres for the first connection.",
            style = MaterialTheme.typography.bodySmall, color = Nx.Muted,
        )
    }
}

@Composable
private fun Check(label: String, ok: Boolean, detail: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(if (ok) "✓" else "✕", color = if (ok) Nx.Ok else Nx.Danger, style = MaterialTheme.typography.titleSmall)
        Spacer(Modifier.width(8.dp))
        Column(Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyMedium)
            Text(detail, style = MaterialTheme.typography.bodySmall, color = if (ok) Nx.Muted else Nx.Warn)
        }
    }
}

/** Plain-text report of everything that matters for phone-to-phone problems. No personal data. */
fun meshReport(diag: Diagnostics, status: MeshStatus): String = buildString {
    appendLine("NEXA mesh report")
    appendLine("Phone: ${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}, Android ${android.os.Build.VERSION.RELEASE} (API ${android.os.Build.VERSION.SDK_INT})")
    appendLine("App: ${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE}) ${BuildConfig.APPLICATION_ID}")
    appendLine("Permissions missing: ${diag.missingPermissions.joinToString().ifEmpty { "none" }}")
    appendLine("Bluetooth on: ${diag.bluetoothOn} · Location on: ${diag.locationOn} (needed: ${diag.locationNeeded})")
    appendLine("Running: ${status.running} · advertising: ${status.advertising} · discovering: ${status.discovering}")
    appendLine("Last error: ${status.lastError ?: "none"}")
    appendLine("Events:")
    status.log.forEach { appendLine("  $it") }
}
