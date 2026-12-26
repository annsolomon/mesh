package com.nexa.app.presentation.components

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.nexa.app.R
import com.nexa.app.presentation.theme.Nx
import com.nexa.app.presentation.theme.severityColors
import kotlin.math.absoluteValue

private val avatarPalette = listOf(
    Color(0xFF7B61FF), Color(0xFF1D9BF0), Color(0xFF00BA7C), Color(0xFFF91880),
    Color(0xFFFFB020), Color(0xFF8B98A5), Color(0xFFFF7A00), Color(0xFF00B4D8),
)

@Composable
fun Avatar(name: String, seed: String, size: Dp = 42.dp, mesh: Boolean = false) {
    val color = avatarPalette[(seed.hashCode().absoluteValue) % avatarPalette.size]
    val initials = name.trim().split(" ").filter { it.isNotEmpty() }.take(2).joinToString("") { it.first().uppercase() }.ifEmpty { "?" }
    Box(
        modifier = Modifier
            .size(size)
            .clip(CircleShape)
            .background(if (mesh) Nx.Raised else color.copy(alpha = 0.22f))
            .then(if (mesh) Modifier.border(1.dp, Nx.Violet, CircleShape) else Modifier),
        contentAlignment = Alignment.Center,
    ) {
        Text(initials, color = if (mesh) Nx.Violet else color, fontWeight = FontWeight.ExtraBold, fontSize = (size.value * 0.38f).sp)
    }
}

/** Verified organisations/officials get the violet check. Never shown for unclaimed mesh devices. */
@Composable
fun VerifiedBadge(size: Dp = 16.dp) {
    Box(
        modifier = Modifier.size(size).clip(CircleShape).background(Nx.Violet),
        contentAlignment = Alignment.Center,
    ) {
        Text("✓", color = Color.White, fontSize = (size.value * 0.62f).sp, fontWeight = FontWeight.ExtraBold)
    }
}

@Composable
fun Tag(text: String, fg: Color = Nx.Muted, bg: Color = Nx.Raised, modifier: Modifier = Modifier) {
    Text(
        text = text,
        color = fg,
        style = MaterialTheme.typography.labelSmall,
        maxLines = 1,
        modifier = modifier.clip(RoundedCornerShape(6.dp)).background(bg).padding(horizontal = 6.dp, vertical = 2.dp),
    )
}

@Composable
fun SeverityTag(severity: String) {
    val c = severityColors(severity)
    Tag(severity, c.fg, c.bg)
}

/** Honesty label: what is real, what is demo. */
@Composable
fun TruthTag(kind: String) {
    when (kind) {
        "REAL" -> Tag("REAL", Nx.Ok, Nx.Ok.copy(alpha = 0.14f))
        "DEMO" -> Tag("DEMO", Nx.Warn, Nx.Warn.copy(alpha = 0.14f))
        "SIMULATED" -> Tag("SIMULATED", Nx.Warn, Nx.Warn.copy(alpha = 0.14f))
        "LOCAL" -> Tag("ON THIS PHONE", Nx.Info, Nx.Info.copy(alpha = 0.14f))
        else -> Tag(kind)
    }
}

@Composable
fun NexaMark(size: Dp = 28.dp) {
    Image(painter = painterResource(R.drawable.ic_nexa_mark), contentDescription = "NEXA", modifier = Modifier.size(size))
}

@Composable
fun Line() = HorizontalDivider(color = Nx.Line, thickness = 0.6.dp)

@Composable
fun SectionTitle(text: String, action: String? = null, onAction: () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 18.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f))
        if (action != null) TextButton(onClick = onAction) { Text(action, color = Nx.Violet) }
    }
}

@Composable
fun EmptyState(title: String, body: String, icon: ImageVector? = null, action: String? = null, onAction: () -> Unit = {}) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 48.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = Nx.Muted, modifier = Modifier.size(36.dp))
        Text(title, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center)
        Text(body, style = MaterialTheme.typography.bodyMedium, color = Nx.Muted, textAlign = TextAlign.Center)
        if (action != null) {
            Spacer(Modifier.height(8.dp))
            PillButton(action, onClick = onAction)
        }
    }
}

@Composable
fun LoadingRow() {
    Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(color = Nx.Violet, strokeWidth = 2.dp, modifier = Modifier.size(26.dp))
    }
}

@Composable
fun Banner(text: String, color: Color = Nx.Info, action: String? = null, onAction: () -> Unit = {}) {
    Row(
        Modifier.fillMaxWidth().background(color.copy(alpha = 0.12f)).padding(horizontal = 16.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(color))
        Spacer(Modifier.width(10.dp))
        Text(text, style = MaterialTheme.typography.bodySmall, color = Nx.Text, modifier = Modifier.weight(1f), maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (action != null) TextButton(onClick = onAction) { Text(action, color = color) }
    }
}

@Composable
fun PillButton(text: String, modifier: Modifier = Modifier, filled: Boolean = true, enabled: Boolean = true, onClick: () -> Unit) {
    val shape = RoundedCornerShape(50)
    androidx.compose.material3.Button(
        onClick = onClick,
        enabled = enabled,
        shape = shape,
        modifier = modifier.height(40.dp),
        colors = androidx.compose.material3.ButtonDefaults.buttonColors(
            containerColor = if (filled) Nx.Text else Color.Transparent,
            contentColor = if (filled) Nx.Black else Nx.Text,
            disabledContainerColor = if (filled) Nx.Text.copy(alpha = 0.4f) else Color.Transparent,
            disabledContentColor = Nx.Black.copy(alpha = 0.6f),
        ),
        border = if (filled) null else androidx.compose.foundation.BorderStroke(1.dp, Nx.Line),
    ) { Text(text, style = MaterialTheme.typography.labelLarge) }
}

@Composable
fun StatTile(label: String, value: String, modifier: Modifier = Modifier, accent: Color = Nx.Text, hint: String? = null) {
    Column(
        modifier.clip(RoundedCornerShape(16.dp)).background(Nx.Surface).border(0.6.dp, Nx.Line, RoundedCornerShape(16.dp)).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = Nx.Muted)
        Text(value, style = MaterialTheme.typography.headlineSmall, color = accent)
        if (hint != null) Text(hint, style = MaterialTheme.typography.bodySmall, color = Nx.Muted)
    }
}
