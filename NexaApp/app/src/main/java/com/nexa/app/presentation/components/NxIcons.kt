package com.nexa.app.presentation.components

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathBuilder
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp

/** Line icons drawn for NEXA (24dp grid, 1.8 stroke) — no extended icon pack needed. */
object NxIcons {
    private fun icon(name: String, block: PathBuilder.() -> Unit): ImageVector =
        ImageVector.Builder(name = name, defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
            .apply {
                path(
                    fill = null,
                    stroke = SolidColor(Color.Black),
                    strokeLineWidth = 1.8f,
                    strokeLineCap = StrokeCap.Round,
                    strokeLineJoin = StrokeJoin.Round,
                    pathBuilder = block,
                )
            }
            .build()

    /** Speech bubble. */
    val Reply = icon("reply") {
        moveTo(4f, 11.5f)
        curveTo(4f, 7.4f, 7.6f, 4.5f, 12f, 4.5f)
        curveTo(16.4f, 4.5f, 20f, 7.4f, 20f, 11.5f)
        curveTo(20f, 15.6f, 16.4f, 18.5f, 12f, 18.5f)
        lineTo(10.5f, 18.5f)
        lineTo(6.5f, 21f)
        lineTo(6.5f, 17f)
        curveTo(5f, 15.6f, 4f, 13.7f, 4f, 11.5f)
        close()
    }

    /** Arrow out of a tray. */
    val ShareUp = icon("share") {
        moveTo(12f, 15f); lineTo(12f, 3.5f)
        moveTo(7.5f, 8f); lineTo(12f, 3.5f); lineTo(16.5f, 8f)
        moveTo(5f, 12.5f); lineTo(5f, 19f); lineTo(19f, 19f); lineTo(19f, 12.5f)
    }

    /** The NEXA relay "N": four nodes on a path. */
    val Mesh = icon("mesh") {
        moveTo(6f, 18f); lineTo(6f, 6f); lineTo(18f, 18f); lineTo(18f, 6f)
        moveTo(4f, 18f); arcToRelative(2f, 2f, 0f, true, false, 4f, 0f); arcToRelative(2f, 2f, 0f, true, false, -4f, 0f)
        moveTo(16f, 6f); arcToRelative(2f, 2f, 0f, true, false, 4f, 0f); arcToRelative(2f, 2f, 0f, true, false, -4f, 0f)
    }

    /** Clipboard with a tick — a tracked public case. */
    val Cases = icon("cases") {
        moveTo(8f, 4.5f); lineTo(6f, 4.5f); lineTo(6f, 20.5f); lineTo(18f, 20.5f); lineTo(18f, 4.5f); lineTo(16f, 4.5f)
        moveTo(9f, 3f); lineTo(15f, 3f); lineTo(15f, 6f); lineTo(9f, 6f); close()
        moveTo(9f, 13f); lineTo(11f, 15f); lineTo(15f, 11f)
    }

    /** Pulse line — explore / insights. */
    val Pulse = icon("pulse") {
        moveTo(3f, 12f); lineTo(7f, 12f); lineTo(9.5f, 6f); lineTo(14f, 18f); lineTo(16.5f, 12f); lineTo(21f, 12f)
    }

    val Cloud = icon("cloud") {
        moveTo(7f, 18f)
        curveTo(4.2f, 18f, 2.5f, 16.2f, 2.5f, 13.8f)
        curveTo(2.5f, 11.6f, 4.1f, 9.9f, 6.3f, 9.7f)
        curveTo(7f, 6.9f, 9.3f, 5f, 12f, 5f)
        curveTo(15.3f, 5f, 17.8f, 7.5f, 17.9f, 10.7f)
        curveTo(19.9f, 11f, 21.5f, 12.6f, 21.5f, 14.5f)
        curveTo(21.5f, 16.5f, 19.9f, 18f, 17.8f, 18f)
        close()
    }
}
