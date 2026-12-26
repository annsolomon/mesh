package com.nexa.app.presentation.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.nexa.app.presentation.theme.Nx

/**
 * Voices-over-time bars. Peaks (z-score spikes computed by the server) are violet;
 * everything else is grey. Height = distinct people, never likes.
 */
@Composable
fun VoiceBars(values: List<Int>, peaks: List<Boolean>, modifier: Modifier = Modifier, height: Dp = 120.dp, baseline: Double? = null) {
    Canvas(modifier.fillMaxWidth().height(height)) {
        if (values.isEmpty()) return@Canvas
        val max = (values.maxOrNull() ?: 1).coerceAtLeast(1).toFloat()
        val gap = 2f
        val barW = ((size.width - gap * (values.size - 1)) / values.size).coerceAtLeast(1f)
        values.forEachIndexed { i, v ->
            val h = (v / max) * (size.height - 4f)
            val x = i * (barW + gap)
            drawRoundRect(
                color = if (peaks.getOrElse(i) { false }) Nx.Violet else Nx.Line,
                topLeft = Offset(x, size.height - h),
                size = Size(barW, h.coerceAtLeast(if (v > 0) 2f else 0f)),
                cornerRadius = CornerRadius(barW / 3f, barW / 3f),
            )
        }
        if (baseline != null && baseline > 0) {
            val y = size.height - (baseline.toFloat() / max) * (size.height - 4f)
            drawLine(
                color = Nx.Muted, start = Offset(0f, y), end = Offset(size.width, y), strokeWidth = 1.5f,
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(8f, 8f)),
            )
        }
    }
}

/** Horizontal share-of-voice bar. */
@Composable
fun ShareBar(fraction: Float, modifier: Modifier = Modifier) {
    Canvas(modifier.fillMaxWidth().height(6.dp)) {
        drawRoundRect(Nx.Raised, cornerRadius = CornerRadius(size.height, size.height))
        drawRoundRect(Nx.Violet, size = Size(size.width * fraction.coerceIn(0f, 1f), size.height), cornerRadius = CornerRadius(size.height, size.height))
    }
}
