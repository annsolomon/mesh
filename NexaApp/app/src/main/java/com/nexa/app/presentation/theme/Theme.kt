package com.nexa.app.presentation.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import com.nexa.app.R

/** NEXA palette: true-black canvas, quiet greys, one violet for "a voice arrived". */
object Nx {
    val Black = Color(0xFF000000)
    val Surface = Color(0xFF0B0B0F)
    val Raised = Color(0xFF16181C)
    val Line = Color(0xFF2F3336)
    val Text = Color(0xFFE7E9EA)
    val Muted = Color(0xFF71767B)
    val Violet = Color(0xFF7B61FF)
    val VioletSoft = Color(0x297B61FF)
    val Like = Color(0xFFF91880)
    val Repost = Color(0xFF00BA7C)
    val Info = Color(0xFF1D9BF0)
    val Warn = Color(0xFFFFB020)
    val Danger = Color(0xFFF4212E)
    val Ok = Color(0xFF00BA7C)
}

@Immutable
data class SeverityColors(val fg: Color, val bg: Color)

fun severityColors(severity: String): SeverityColors = when (severity) {
    "CRITICAL" -> SeverityColors(Color(0xFFFF6B75), Color(0x33F4212E))
    "HIGH" -> SeverityColors(Color(0xFFFFB020), Color(0x2EFFB020))
    "MODERATE" -> SeverityColors(Color(0xFF8AC7FF), Color(0x291D9BF0))
    else -> SeverityColors(Nx.Muted, Color(0x1F71767B))
}

val Schibsted = FontFamily(
    Font(R.font.schibsted_regular, FontWeight.Normal),
    Font(R.font.schibsted_medium, FontWeight.Medium),
    Font(R.font.schibsted_bold, FontWeight.Bold),
    Font(R.font.schibsted_extrabold, FontWeight.ExtraBold),
)

private val colors = darkColorScheme(
    primary = Nx.Violet,
    onPrimary = Color.White,
    primaryContainer = Nx.VioletSoft,
    onPrimaryContainer = Nx.Text,
    secondary = Nx.Info,
    background = Nx.Black,
    onBackground = Nx.Text,
    surface = Nx.Black,
    onSurface = Nx.Text,
    surfaceVariant = Nx.Raised,
    onSurfaceVariant = Nx.Muted,
    outline = Nx.Line,
    outlineVariant = Nx.Line,
    error = Nx.Danger,
)

private fun style(size: Int, weight: FontWeight, line: Int, spacing: Double = 0.0) =
    TextStyle(fontFamily = Schibsted, fontWeight = weight, fontSize = size.sp, lineHeight = line.sp, letterSpacing = spacing.sp)

private val type = Typography(
    displaySmall = style(34, FontWeight.ExtraBold, 40, -0.8),
    headlineMedium = style(26, FontWeight.ExtraBold, 32, -0.5),
    headlineSmall = style(22, FontWeight.ExtraBold, 28, -0.3),
    titleLarge = style(20, FontWeight.ExtraBold, 26, -0.2),
    titleMedium = style(16, FontWeight.Bold, 22),
    titleSmall = style(15, FontWeight.Bold, 20),
    bodyLarge = style(15, FontWeight.Normal, 21),
    bodyMedium = style(15, FontWeight.Normal, 20),
    bodySmall = style(13, FontWeight.Normal, 17),
    labelLarge = style(15, FontWeight.Bold, 20),
    labelMedium = style(13, FontWeight.Medium, 16),
    labelSmall = style(11, FontWeight.Bold, 14, 0.4),
)

data class NexaEnv(val online: Boolean = false, val meshRunning: Boolean = false)
val LocalNexaEnv = staticCompositionLocalOf { NexaEnv() }

@Composable
fun NexaTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = colors, typography = type, content = content)
}
